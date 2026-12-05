#!/usr/bin/env python3
"""Upload a source release and deploy it to EC2 using SSM, without SSH."""
import argparse
import base64
import hashlib
import json
import os
import shlex
import tarfile
import tempfile
import time
from pathlib import Path

import boto3

ROOT = Path(__file__).resolve().parents[2]
EXCLUDED = {"node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build", ".aws"}


def archive_filter(member):
    parts = Path(member.name).parts
    if any(part in EXCLUDED or part.startswith(".env") for part in parts):
        return None
    if not (member.isfile() or member.isdir()):
        return None
    member.uid = member.gid = 0
    member.uname = member.gname = "root"
    member.mode &= ~0o022
    return member


def stack_outputs(session, name):
    stack = session.client("cloudformation").describe_stacks(StackName=name)["Stacks"][0]
    values = {item["OutputKey"]: item["OutputValue"] for item in stack["Outputs"]}
    values["Region"] = session.region_name
    values["StackName"] = stack.get("StackName", name)
    return values


def require_deployment_permission(mode, region):
    """Explicit usage approval is separate from authentication and from local checks."""
    if mode == "student":
        if region != "us-east-1":
            raise RuntimeError("The student sandbox only permits us-east-1")
        if os.environ.get("FRN_ALLOW_LAB_USAGE") != "1":
            raise RuntimeError("Lab usage is not approved. Set FRN_ALLOW_LAB_USAGE=1 only after school-funded AWS usage is authorized.")
    elif mode == "standard":
        if os.environ.get("FRN_ALLOW_BILLABLE_AWS") != "1":
            raise RuntimeError("Billable AWS deployment is disabled. Set FRN_ALLOW_BILLABLE_AWS=1 only after usage is authorized.")
    else:
        raise RuntimeError(f"Unknown deployment mode: {mode}")


def remote_commands(bucket, key, digest, settings):
    payload = base64.b64encode(json.dumps(settings).encode()).decode()
    source = shlex.quote(f"s3://{bucket}/{key}")
    return [
        "set -eu",
        "install -d -m 755 /opt/frn/releases",
        # A fresh directory allows redeploying a commit after a failed dependency install.
        f"release_dir=$(mktemp -d /opt/frn/releases/{digest[:12]}.XXXXXX)",
        'chmod 755 "$release_dir"',
        f'aws s3 cp {source} "$release_dir/source.tar.gz" --region {shlex.quote(settings["Region"])}',
        f'printf \'%s  %s\\n\' {shlex.quote(digest)} "$release_dir/source.tar.gz" | sha256sum --check --status',
        'tar -xzf "$release_dir/source.tar.gz" -C "$release_dir"',
        f'bash "$release_dir/infra/ec2/setup.sh" "$release_dir" {shlex.quote(payload)}',
    ]


def wait_for_command(ssm, command_id, instance_id, timeout=1200):
    deadline = time.monotonic() + timeout
    previous = None
    while time.monotonic() < deadline:
        try:
            result = ssm.get_command_invocation(CommandId=command_id, InstanceId=instance_id)
        except ssm.exceptions.InvocationDoesNotExist:
            time.sleep(5)
            continue
        status = result["Status"]
        if status != previous:
            print(f"SSM deployment: {status}", flush=True)
            previous = status
        if status == "Success":
            print(result.get("StandardOutputContent", ""))
            return
        if status in {"Failed", "Cancelled", "TimedOut", "Cancelling"}:
            print(result.get("StandardOutputContent", ""))
            print(result.get("StandardErrorContent", ""))
            raise RuntimeError(f"SSM command {command_id} {status}; see deployment logs in CloudWatch")
        time.sleep(5)
    raise TimeoutError(f"Timed out waiting for {command_id}; the command may still be running")


def deploy(session, settings):
    require_deployment_permission(settings.get("DeploymentMode", "standard"), session.region_name)
    ssm = session.client("ssm")
    instance_id = settings["ApiInstanceId"]
    for attempt in range(60):
        nodes = ssm.describe_instance_information(Filters=[{"Key": "InstanceIds", "Values": [instance_id]}])["InstanceInformationList"]
        if nodes and nodes[0]["PingStatus"] == "Online":
            break
        if attempt % 6 == 0:
            print("Waiting for the EC2 Systems Manager agent...", flush=True)
        time.sleep(5)
    else:
        raise RuntimeError("EC2 did not register with SSM; check cloud-init and its instance profile")
    with tempfile.TemporaryDirectory(prefix="frn-release-") as temp:
        archive = Path(temp) / "source.tar.gz"
        with tarfile.open(archive, "w:gz") as output:
            for name in ("infra/ec2", "db", "backend"):
                path = ROOT / name
                if path.exists():
                    output.add(path, arcname=name, filter=archive_filter)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        key = f"releases/{digest}.tar.gz"
        session.client("s3").upload_file(str(archive), settings["ArtifactBucket"], key)
    response = ssm.send_command(
        InstanceIds=[instance_id], DocumentName="AWS-RunShellScript", TimeoutSeconds=600,
        Parameters={"commands": remote_commands(settings["ArtifactBucket"], key, digest, settings), "executionTimeout": ["1200"]},
        CloudWatchOutputConfig={"CloudWatchOutputEnabled": True, "CloudWatchLogGroupName": settings["DeployLogGroup"]},
        Comment="Food Rescue Network source deployment",
    )
    command_id = response["Command"]["CommandId"]
    print(f"SSM command: {command_id}", flush=True)
    wait_for_command(ssm, command_id, instance_id)


def update_expiry(session, settings=None):
    if settings and settings.get("DeploymentMode") == "student":
        from student import deploy_expiry
        deploy_expiry(session, settings["StackName"])
        return
    package = ROOT / "lambda/expiry/build/expiry.zip"
    if not package.is_file():
        raise RuntimeError("Run scripts/expiry/package.sh before --update-expiry")
    client = session.client("lambda")
    client.update_function_code(FunctionName="frn-listing-expiry", ZipFile=package.read_bytes())
    client.get_waiter("function_updated_v2").wait(FunctionName="frn-listing-expiry")
    print("Expiry Lambda code updated.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stack", default=os.environ.get("STACK_NAME", "food-rescue-network"))
    parser.add_argument("--outputs", action="store_true", help="Print non-secret stack outputs only")
    parser.add_argument("--update-expiry", action="store_true")
    args = parser.parse_args()
    aws_session = boto3.Session()
    if not aws_session.region_name:
        parser.error("Set AWS_REGION and AWS_DEFAULT_REGION, or configure a profile region")
    outputs = stack_outputs(aws_session, args.stack)
    if args.outputs:
        print(json.dumps(outputs, indent=2))
    else:
        deploy(aws_session, outputs)
        if args.update_expiry:
            update_expiry(aws_session, outputs)
