"""Verify sandbox constraints, explicit usage approval and secret-safe deployment."""
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

from cfnlint.decode import decode
from botocore.exceptions import ClientError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts/infra"))
import student
from release import require_deployment_permission


class PermissionTests(unittest.TestCase):
    def test_authentication_does_not_authorize_billable_usage(self):
        with patch.dict(os.environ, {}, clear=True):
            for mode in ("student", "standard"):
                with self.subTest(mode=mode), self.assertRaises(RuntimeError):
                    require_deployment_permission(mode, "us-east-1")

    def test_student_cannot_use_another_region_even_with_approval(self):
        with patch.dict(os.environ, {"FRN_ALLOW_LAB_USAGE": "1"}):
            with self.assertRaisesRegex(RuntimeError, "us-east-1"):
                require_deployment_permission("student", "eu-central-1")
            require_deployment_permission("student", "us-east-1")

    def test_shell_deployment_stops_before_any_aws_call_without_approval(self):
        with tempfile.TemporaryDirectory() as temp:
            marker = Path(temp) / "aws-called"
            cli = Path(temp) / "aws"
            cli.write_text(f"#!/bin/sh\ntouch '{marker}'\nexit 99\n")
            cli.chmod(0o755)
            for mode in ("student", "standard"):
                result = subprocess.run(["bash", "scripts/infra/deploy.sh"], cwd=ROOT, capture_output=True, text=True,
                    env={**os.environ, "PATH": f"{temp}:{os.environ['PATH']}", "AWS_REGION": "us-east-1",
                         "DEPLOYMENT_MODE": mode, "FRN_ALLOW_LAB_USAGE": "0", "FRN_ALLOW_BILLABLE_AWS": "0"})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("not been approved", result.stderr)
                self.assertFalse(marker.exists(), "AWS CLI must not be invoked before approval")


class TemplateTests(unittest.TestCase):
    @staticmethod
    def active_resources(mode):
        template, errors = decode(str(ROOT / "infra/stack.yaml"))
        if errors:
            raise AssertionError(errors)
        parameters = {name: info.get("Default") for name, info in template["Parameters"].items()}
        parameters["DeploymentMode"] = mode
        absent = object()

        def resolve(value):
            if isinstance(value, list):
                return [resolve(item) for item in value]
            if not isinstance(value, dict):
                return value
            if "Ref" in value:
                if value["Ref"] == "AWS::NoValue":
                    return absent
                return parameters.get(value["Ref"], f"resource:{value['Ref']}")
            if set(value) == {"Condition"} and isinstance(value["Condition"], str):
                return resolve(template["Conditions"][value["Condition"]])
            if "Fn::Equals" in value:
                a, b = resolve(value["Fn::Equals"])
                return a == b
            if "Fn::And" in value:
                return all(resolve(value["Fn::And"]))
            if "Fn::Not" in value:
                return not resolve(value["Fn::Not"])[0]
            if "Fn::If" in value:
                condition, yes, no = value["Fn::If"]
                return resolve(yes if resolve(template["Conditions"][condition]) else no)
            result = {}
            for key, item in value.items():
                item = resolve(item)
                if item is not absent:
                    result[key] = item
            return result

        return {name: resolve(resource) for name, resource in template["Resources"].items()
                if "Condition" not in resource or resolve(template["Conditions"][resource["Condition"]])}

    def test_student_plan_has_no_iam_changes_or_secrets_manager_requirement(self):
        resources = self.active_resources("student")
        self.assertFalse(any(item["Type"].startswith("AWS::IAM::") for item in resources.values()))
        self.assertNotIn("ApiAddress", resources)
        self.assertEqual(resources["ApiInstance"]["Properties"]["IamInstanceProfile"], "LabInstanceProfile")
        database = resources["Database"]["Properties"]
        self.assertNotIn("ManageMasterUserPassword", database)
        self.assertIn("ssm-secure", str(database["MasterUserPassword"]))
        self.assertFalse(database["EnableIAMDatabaseAuthentication"])

    def test_student_storage_fits_the_verified_lab_limits(self):
        resources = self.active_resources("student")
        ebs = resources["ApiInstance"]["Properties"]["BlockDeviceMappings"][0]["Ebs"]
        database = resources["Database"]["Properties"]
        self.assertEqual(ebs["VolumeType"], "gp2")
        self.assertLessEqual(ebs["VolumeSize"], 35)
        self.assertEqual(database["StorageType"], "gp2")
        self.assertLessEqual(int(database["AllocatedStorage"]), 100)
        self.assertNotIn("MaxAllocatedStorage", database)
        self.assertFalse(database["MultiAZ"])

    def test_standard_mode_keeps_its_separate_roles_and_iam_database_auth(self):
        resources = self.active_resources("standard")
        self.assertIn("DeployRole", resources)
        self.assertIn("ApiRole", resources)
        self.assertIn("GitHubOidc", resources)
        self.assertTrue(resources["Database"]["Properties"]["ManageMasterUserPassword"])
        self.assertTrue(resources["Database"]["Properties"]["EnableIAMDatabaseAuthentication"])

    def test_student_expiry_never_owns_shared_iam_roles(self):
        template, _ = decode(str(ROOT / "infra/student-expiry.yaml"))
        resources = template["Resources"]
        self.assertFalse(any(item["Type"].startswith("AWS::IAM::") for item in resources.values()))
        self.assertEqual(resources["ExpirySchedule"]["Properties"]["State"], "DISABLED")
        variables = resources["ExpiryFunction"]["Properties"]["Environment"]["Variables"]
        self.assertNotIn("DB_PASSWORD", variables)


class StudentDeploymentTests(unittest.TestCase):
    def setUp(self):
        self.session = Mock(region_name="us-east-1")
        self.clients = {name: Mock() for name in ("events", "s3", "ssm", "lambda", "iam", "sts", "cloudformation")}
        self.session.client.side_effect = self.clients.__getitem__
        self.clients["ssm"].get_parameter.return_value = {"Parameter": {"Value": "dedicated-expiry-secret"}}
        self.clients["lambda"].get_function_configuration.return_value = {"Environment": {"Variables": {"DB_USER": "expiry_lambda"}}}
        self.settings = {"DeploymentMode": "student", "StackName": "food-rescue-network", "LabRoleArn": "lab-role",
                         "VpcId": "vpc-test", "PrivateSubnetIds": "subnet-a,subnet-b", "DatabaseSecurityGroupId": "sg-test",
                         "DatabaseHost": "private.example", "ArtifactBucket": "artifact-bucket", "ExpiryPasswordParameter": "/frn/db/expiry-password"}

    def exercise_expiry(self, response):
        self.clients["lambda"].invoke.return_value = response
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {"FRN_ALLOW_LAB_USAGE": "1"}), \
             patch.object(student, "stack_outputs", return_value=self.settings), patch.object(student, "ROOT", Path(temp)):
            package = Path(temp) / "lambda/expiry/build/expiry.zip"
            package.parent.mkdir(parents=True)
            package.write_bytes(b"test archive")
            command = Mock()
            output = io.StringIO()
            with redirect_stdout(output):
                student.deploy_expiry(self.session, "food-rescue-network", run=command)
            self.assertNotIn("dedicated-expiry-secret", str(command.call_args))
            self.assertNotIn("dedicated-expiry-secret", output.getvalue())
        return command

    def test_password_stays_out_of_cli_and_logs_and_schedule_starts_after_verification(self):
        command = self.exercise_expiry({"Payload": io.BytesIO(b'{"dryRun":true}')})
        self.assertNotIn("--capabilities", command.call_args.args[0])
        self.assertNotIn("iam", [call.args[0] for call in self.session.client.call_args_list])
        variables = self.clients["lambda"].update_function_configuration.call_args.kwargs["Environment"]["Variables"]
        self.assertEqual(variables["DB_PASSWORD"], "dedicated-expiry-secret")
        self.clients["events"].disable_rule.assert_called_once()
        self.clients["events"].enable_rule.assert_called_once()

    def test_failed_lambda_verification_keeps_schedule_disabled(self):
        with self.assertRaisesRegex(RuntimeError, "schedule remains disabled"):
            self.exercise_expiry({"FunctionError": "Unhandled", "Payload": io.BytesIO(b'{"errorMessage":"connection failed"}')})
        self.clients["events"].enable_rule.assert_not_called()

    def test_prepare_without_usage_approval_makes_no_aws_calls(self):
        with patch.dict(os.environ, {"FRN_ALLOW_LAB_USAGE": "0"}), self.assertRaises(RuntimeError):
            student.prepare(self.session, "food-rescue-network")
        self.session.client.assert_not_called()

    def test_preflight_rejects_an_instance_profile_with_the_wrong_role(self):
        role = "arn:aws:iam::123456789012:role/LabRole"
        self.clients["sts"].get_caller_identity.return_value = {"Account": "123456789012"}
        self.clients["iam"].get_role.return_value = {"Role": {"Arn": role}}
        self.clients["iam"].get_instance_profile.return_value = {"InstanceProfile": {"Roles": []}}
        with self.assertRaisesRegex(RuntimeError, "does not contain LabRole"):
            student.preflight(self.session)

    def test_existing_standard_stack_cannot_be_converted_to_student_mode(self):
        self.clients["cloudformation"].describe_stacks.return_value = {"Stacks": [{"Outputs": []}]}
        with self.assertRaisesRegex(RuntimeError, "Refusing to change"):
            student.check_mode(self.session, "food-rescue-network", "student")

    def test_missing_stack_is_allowed_but_permission_errors_are_not_hidden(self):
        api = self.clients["cloudformation"].describe_stacks
        api.side_effect = ClientError({"Error": {"Code": "ValidationError", "Message": "Stack does not exist"}}, "DescribeStacks")
        student.check_mode(self.session, "food-rescue-network", "student")
        api.side_effect = ClientError({"Error": {"Code": "AccessDenied", "Message": "Denied"}}, "DescribeStacks")
        with self.assertRaises(ClientError):
            student.check_mode(self.session, "food-rescue-network", "student")

    def test_cleanup_preserves_foreign_parameters_and_ignores_missing_ones(self):
        def tags(ResourceType, ResourceId):
            if ResourceId == "/frn/db/expiry-password":
                raise ClientError({"Error": {"Code": "InvalidResourceId", "Message": "Missing"}}, "ListTagsForResource")
            owner = "food-rescue-network" if ResourceId == student.MASTER_PARAMETER else "another-stack"
            return {"TagList": [{"Key": "StackName", "Value": owner}]}
        self.clients["ssm"].list_tags_for_resource.side_effect = tags
        with redirect_stdout(io.StringIO()):
            student.cleanup_parameters(self.session, "food-rescue-network")
        self.clients["ssm"].delete_parameter.assert_called_once_with(Name=student.MASTER_PARAMETER)


if __name__ == "__main__":
    unittest.main()
