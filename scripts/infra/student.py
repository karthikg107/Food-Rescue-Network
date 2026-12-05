#!/usr/bin/env python3
"""Student sandbox setup using existing roles and temporary AWS credentials only."""
import argparse
import hashlib
import json
import os
import secrets
import subprocess

import boto3
from botocore.exceptions import ClientError

from release import ROOT, require_deployment_permission, stack_outputs

MASTER_PARAMETER = "/frn/db/master-password"


def check_mode(session, stack, mode):
    try:
        existing = session.client("cloudformation").describe_stacks(StackName=stack)["Stacks"][0]
    except ClientError as error:
        if error.response["Error"]["Code"] == "ValidationError" and "does not exist" in error.response["Error"]["Message"]:
            return
        raise
    outputs = {item["OutputKey"]: item["OutputValue"] for item in existing.get("Outputs", [])}
    # Stacks deployed before mode support were all standard-account stacks.
    if outputs.get("DeploymentMode", "standard") != mode:
        raise RuntimeError("Refusing to change an existing stack's deployment mode. Use a separate stack name/account.")


def preflight(session):
    if session.region_name != "us-east-1":
        raise RuntimeError("The student sandbox only permits us-east-1")
    identity = session.client("sts").get_caller_identity()
    iam = session.client("iam")
    role = iam.get_role(RoleName="LabRole")["Role"]
    profile = iam.get_instance_profile(InstanceProfileName="LabInstanceProfile")["InstanceProfile"]
    if role["Arn"].split(":")[4] != identity["Account"]:
        raise RuntimeError("LabRole belongs to a different account")
    if not any(item["Arn"] == role["Arn"] for item in profile["Roles"]):
        raise RuntimeError("LabInstanceProfile does not contain LabRole")
    return {"Account": identity["Account"], "Region": session.region_name,
            "LabRoleArn": role["Arn"], "InstanceProfile": profile["InstanceProfileName"]}


def prepare(session, stack):
    require_deployment_permission("student", session.region_name)
    result = preflight(session)
    ssm = session.client("ssm")
    try:
        ssm.get_parameter(Name=MASTER_PARAMETER)  # Do not decrypt or print it locally.
        tags = ssm.list_tags_for_resource(ResourceType="Parameter", ResourceId=MASTER_PARAMETER)["TagList"]
        if {item["Key"]: item["Value"] for item in tags}.get("StackName") != stack:
            raise RuntimeError("Existing master-password parameter belongs to another stack; it will not be overwritten")
    except ssm.exceptions.ParameterNotFound:
        ssm.put_parameter(
            Name=MASTER_PARAMETER, Value=secrets.token_urlsafe(36), Type="SecureString", Overwrite=False,
            Tags=[{"Key": "Project", "Value": "food-rescue-network"}, {"Key": "StackName", "Value": stack}],
        )
    return result


def deploy_expiry(session, stack, run=subprocess.run):
    require_deployment_permission("student", session.region_name)
    settings = stack_outputs(session, stack)
    if settings.get("DeploymentMode") != "student":
        raise RuntimeError("Student expiry deployment requires a student-mode stack")
    package = ROOT / "lambda/expiry/build/expiry.zip"
    payload = package.read_bytes()
    key = f"releases/expiry-{hashlib.sha256(payload).hexdigest()}.zip"
    events = session.client("events")
    rule_name = "frn-listing-expiry-schedule"
    try:
        events.disable_rule(Name=rule_name)
    except events.exceptions.ResourceNotFoundException:
        pass
    session.client("s3").upload_file(str(package), settings["ArtifactBucket"], key)
    parameters = {
        "LabRoleArn": settings["LabRoleArn"], "VpcId": settings["VpcId"],
        "PrivateSubnetIds": settings["PrivateSubnetIds"],
        "DatabaseSecurityGroupId": settings["DatabaseSecurityGroupId"],
        "DatabaseHost": settings["DatabaseHost"], "ArtifactBucket": settings["ArtifactBucket"], "PackageKey": key,
    }
    run(["aws", "cloudformation", "deploy", "--stack-name", f"{stack}-expiry",
         "--template-file", str(ROOT / "infra/student-expiry.yaml"),
         "--parameter-overrides", *(f"{name}={value}" for name, value in parameters.items()),
         "--tags", "Project=food-rescue-network", "Owner=Dereck", "--no-fail-on-empty-changeset"], check=True)
    password = session.client("ssm").get_parameter(
        Name=settings["ExpiryPasswordParameter"], WithDecryption=True
    )["Parameter"]["Value"]
    client = session.client("lambda")
    configuration = client.get_function_configuration(FunctionName="frn-listing-expiry")
    variables = {**configuration["Environment"]["Variables"], "DB_PASSWORD": password}
    # Private Lambda has no NAT/SSM endpoint. Its dedicated DB password is sent
    # directly to the encrypted Lambda environment, never CLI arguments or logs.
    client.update_function_configuration(FunctionName="frn-listing-expiry", Environment={"Variables": variables})
    client.get_waiter("function_updated_v2").wait(FunctionName="frn-listing-expiry")
    response = client.invoke(FunctionName="frn-listing-expiry", Payload=b'{"dryRun":true,"source":"deploy"}')
    result = json.loads(response["Payload"].read())
    if response.get("FunctionError") or result.get("dryRun") is not True:
        raise RuntimeError("Expiry dry run failed; the schedule remains disabled. Inspect CloudWatch logs.")
    events.enable_rule(Name=rule_name)
    print("Student expiry Lambda configured and dry-run verified; five-minute schedule enabled.")


def cleanup_parameters(session, stack):
    """Delete only parameters tagged as owned by this exact disposable stack."""
    ssm = session.client("ssm")
    for name in (MASTER_PARAMETER, "/frn/db/app-password", "/frn/db/expiry-password"):
        try:
            tags = ssm.list_tags_for_resource(ResourceType="Parameter", ResourceId=name)["TagList"]
        except ClientError as error:
            if error.response["Error"]["Code"] in {"InvalidResourceId", "ParameterNotFound"}:
                continue
            raise
        if {item["Key"]: item["Value"] for item in tags}.get("StackName") == stack:
            ssm.delete_parameter(Name=name)
        else:
            print(f"Preserved parameter not owned by this stack: {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["preflight", "prepare", "expiry", "cleanup-parameters", "check-mode"])
    parser.add_argument("--stack", default=os.environ.get("STACK_NAME", "food-rescue-network"))
    parser.add_argument("--mode", choices=["student", "standard"], default="student")
    args = parser.parse_args()
    session = boto3.Session()
    if args.command == "check-mode":
        check_mode(session, args.stack, args.mode)
    elif args.command == "preflight":
        print(json.dumps(preflight(session), indent=2))
    elif args.command == "prepare":
        print(json.dumps(prepare(session, args.stack), indent=2))
    elif args.command == "expiry":
        deploy_expiry(session, args.stack)
    else:
        if session.region_name != "us-east-1":
            parser.error("The student sandbox only permits us-east-1")
        cleanup_parameters(session, args.stack)
