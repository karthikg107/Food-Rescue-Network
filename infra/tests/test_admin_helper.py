import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("admin_helper", ROOT / "db/run_as_admin_on_ec2.py")
admin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(admin)


class AdminHelperTests(unittest.TestCase):
    def test_existing_standard_account_call_is_compatible(self):
        secret = Mock()
        secret.get_secret_value.return_value = {"SecretString": json.dumps({"username": "frn_admin", "password": "standard-test-secret"})}
        result = admin.admin_environment({"DatabaseHost": "private.example", "DatabaseSecretArn": "test-secret"}, secret)
        self.assertEqual(result["DB_PASSWORD"], "standard-test-secret")
        self.assertEqual(result["DB_SSL"], "verify")

    def test_student_helper_only_uses_ssm_and_keeps_secret_out_of_arguments(self):
        settings = {"DeploymentMode": "student", "Region": "us-east-1", "DatabaseHost": "private.example",
                    "MasterPasswordParameter": "/frn/db/master-password"}
        ssm = Mock()
        ssm.get_parameter.return_value = {"Parameter": {"Value": "student-test-secret"}}
        session = Mock()
        session.client.return_value = ssm
        process = Mock(return_value=Mock(returncode=0))
        with tempfile.TemporaryDirectory() as temp:
            config = Path(temp) / "config.json"
            config.write_text(json.dumps(settings))
            with patch.object(admin, "CONFIG", config), patch("boto3.Session", return_value=session), \
                 patch.object(admin.subprocess, "run", process):
                self.assertEqual(admin.main(["status"]), 0)
        session.client.assert_called_once_with("ssm")
        ssm.get_parameter.assert_called_once_with(Name="/frn/db/master-password", WithDecryption=True)
        self.assertNotIn("student-test-secret", str(process.call_args.args))
        self.assertEqual(process.call_args.kwargs["env"]["DB_PASSWORD"], "student-test-secret")
