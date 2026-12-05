"""Exercise deployment failure handling and prevent secrets escaping into releases."""
import importlib.util
import io
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("release", ROOT / "scripts/infra/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def test_archive_omits_secrets_dependencies_and_symlinks(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ("backend/start.sh", "backend/.env", "backend/.env.local", "backend/node_modules/lib/key", "backend/.aws/credentials"):
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("secret or source")
            (root / "backend/leaked-credentials").symlink_to(root / "backend/.env")
            output = root / "release.tar.gz"
            with tarfile.open(output, "w:gz") as archive:
                archive.add(root / "backend", arcname="backend", filter=release.archive_filter)
            with tarfile.open(output) as archive:
                files = [member.name for member in archive if member.isfile()]
            self.assertEqual(files, ["backend/start.sh"])

    def test_remote_script_checks_checksum_before_running_release(self):
        digest = "a" * 64
        script = "\n".join(release.remote_commands("bucket", "releases/source.tar.gz", digest, {"Region": "eu-central-1"}))
        self.assertLess(script.index("sha256sum --check"), script.index("tar -xzf"))
        self.assertLess(script.index("tar -xzf"), script.index("setup.sh"))
        self.assertIn("set -eu", script)

    def test_failed_remote_command_fails_the_pipeline(self):
        ssm = Mock()
        ssm.get_command_invocation.return_value = {"Status": "Failed", "StandardErrorContent": "health check failed"}
        with redirect_stdout(io.StringIO()), self.assertRaisesRegex(RuntimeError, "Failed"):
            release.wait_for_command(ssm, "command", "instance")

    def test_waits_until_remote_execution_succeeds(self):
        ssm = Mock()
        ssm.get_command_invocation.side_effect = [{"Status": "InProgress"}, {"Status": "Success"}]
        with patch.object(release.time, "sleep"), redirect_stdout(io.StringIO()):
            release.wait_for_command(ssm, "command", "instance")
        self.assertEqual(ssm.get_command_invocation.call_count, 2)

    def test_timeout_does_not_report_success(self):
        with self.assertRaises(TimeoutError):
            release.wait_for_command(Mock(), "command", "instance", timeout=0)


if __name__ == "__main__":
    unittest.main()
