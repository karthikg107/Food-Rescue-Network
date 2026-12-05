"""Run only against an explicitly disposable, loopback PostgreSQL instance."""
import importlib.util
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import pg8000.native

ROOT = Path(__file__).resolve().parents[2]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


database = load("database", ROOT / "infra/ec2/database.py")
expiry = load("expiry_handler", ROOT / "lambda/expiry/handler.py")


@unittest.skipUnless(os.environ.get("FRN_TEST_DB_IS_DISPOSABLE") == "yes", "Requires an explicitly disposable PostgreSQL instance")
class DatabaseIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        host = os.environ.get("FRN_TEST_DB_HOST", "127.0.0.1")
        if host not in {"127.0.0.1", "localhost"}:
            raise RuntimeError("Integration tests only support a local disposable database")
        cls.connection = {
            "host": host, "port": int(os.environ.get("FRN_TEST_DB_PORT", "5432")),
            "database": "foodrescue", "user": os.environ.get("FRN_TEST_DB_USER", "postgres"),
            "password": os.environ.get("FRN_TEST_DB_PASSWORD", "local-test-only"),
        }
        cls.env = {**os.environ, "DB_HOST": host, "DB_PORT": str(cls.connection["port"]),
                   "DB_NAME": "foodrescue", "DB_USER": cls.connection["user"],
                   "DB_PASSWORD": cls.connection["password"], "DB_SSL": "disable", "DB_SSL_CA": "unused-in-local-tests"}
        session = Mock()
        secrets = Mock()
        secrets.get_secret_value.return_value = {"SecretString": json.dumps({
            "username": cls.connection["user"], "password": cls.connection["password"],
        })}
        ssm = Mock()
        ssm.get_parameter.return_value = {"Parameter": {"Value": "runtime-test-only"}}
        session.client.side_effect = lambda name: {"secretsmanager": secrets, "ssm": ssm}[name]
        with patch.object(database, "environment", return_value=dict(cls.env)), \
             patch.object(database.ssl, "create_default_context", return_value=False):
            database.bootstrap(ROOT, {"DatabaseSecretArn": "test-secret"}, session)

    def test_application_role_can_reserve_but_cannot_administer(self):
        con = pg8000.native.Connection(**{**self.connection, "user": "frn_app", "password": "runtime-test-only"})
        try:
            self.assertEqual(con.run("SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user"), [[False, False, False]])
            con.run("SELECT * FROM v_active_listings")
            con.run("BEGIN")
            try:
                location = con.run("INSERT INTO locations (name) VALUES ('Infrastructure test location') RETURNING id")[0][0]
                provider = con.run("INSERT INTO users (display_name, demo_identifier, role, location_id) VALUES ('Test provider', 'infra.provider@example.org', 'PROVIDER', :location) RETURNING id", location=location)[0][0]
                recipient = con.run("INSERT INTO users (display_name, demo_identifier, role) VALUES ('Test recipient', 'infra.recipient@example.org', 'RECIPIENT') RETURNING id")[0][0]
                listing = con.run("INSERT INTO listings (provider_id, location_id, title, quantity_offered, quantity_available, pickup_start, pickup_end) VALUES (:provider, :location, 'Test food', 3, 3, now(), now() + interval '1 hour') RETURNING id", provider=provider, location=location)[0][0]
                con.run("UPDATE listings SET quantity_available = quantity_available - 1 WHERE id = :listing", listing=listing)
                reservation = con.run("INSERT INTO reservations (listing_id, recipient_id, quantity) VALUES (:listing, :recipient, 1) RETURNING id", listing=listing, recipient=recipient)
                self.assertEqual(len(reservation), 1)
            finally:
                con.run("ROLLBACK")
            with self.assertRaises(pg8000.native.DatabaseError):
                con.run("DELETE FROM schema_migrations")
            with self.assertRaises(pg8000.native.DatabaseError):
                con.run("CREATE TABLE should_not_be_allowed (id integer)")
        finally:
            con.close()

    def test_expiry_runs_on_real_postgres_with_its_limited_role(self):
        subprocess.run([sys.executable, str(ROOT / "db/dbtool.py"), "seed", "--yes"], env=self.env, check=True)
        admin = pg8000.native.Connection(**self.connection)
        # CI uses password auth rather than RDS IAM; role privileges are the same.
        try:
            admin.run("ALTER ROLE expiry_lambda PASSWORD 'expiry-test-only'")
        finally:
            admin.close()
        con = pg8000.native.Connection(**{**self.connection, "user": "expiry_lambda", "password": "expiry-test-only"})
        try:
            self.assertEqual(expiry.expire_listings(con, "integration-test", "test"), [7])
            self.assertEqual(expiry.expire_listings(con, "integration-test-2", "test"), [])
            self.assertEqual(con.run("SELECT expired_count FROM expiry_runs ORDER BY id"), [[1], [0]])
            with self.assertRaises(pg8000.native.DatabaseError):
                con.run("UPDATE listings SET title = 'forbidden' WHERE id = 1")
        finally:
            con.close()
        subprocess.run([sys.executable, str(ROOT / "db/dbtool.py"), "check"], env=self.env, check=True)

    def test_student_bootstrap_uses_ssm_and_removes_iam_auth_membership(self):
        admin = pg8000.native.Connection(**self.connection)
        try:
            admin.run("CREATE ROLE rds_iam")
            admin.run("GRANT rds_iam TO expiry_lambda")
            ssm = Mock()
            passwords = {"/test/master": self.connection["password"], "/frn/db/app-password": "runtime-test-only",
                         "/test/expiry": "student-expiry-test-only"}
            ssm.get_parameter.side_effect = lambda Name, **kwargs: {"Parameter": {"Value": passwords[Name]}}
            session = Mock()
            session.client.return_value = ssm
            settings = {"DeploymentMode": "student", "MasterPasswordParameter": "/test/master", "ExpiryPasswordParameter": "/test/expiry"}
            # The disposable local instance's administrator name differs from RDS.
            local_environment = {**self.env}
            administrator = {"username": self.connection["user"], "password": self.connection["password"]}
            self.assertEqual(database.administrator(settings, session), {"username": "frn_admin", "password": self.connection["password"]})
            with patch.object(database, "administrator", return_value=administrator), \
                 patch.object(database, "environment", return_value=local_environment), \
                 patch.object(database.ssl, "create_default_context", return_value=False):
                database.bootstrap(ROOT, settings, session)
            self.assertFalse(admin.run("SELECT pg_has_role('expiry_lambda', 'rds_iam', 'MEMBER')")[0][0])
            con = pg8000.native.Connection(**{**self.connection, "user": "expiry_lambda", "password": "student-expiry-test-only"})
            try:
                self.assertEqual(con.run("SELECT current_user"), [["expiry_lambda"]])
            finally:
                con.close()
            self.assertTrue(all(call.args == ("ssm",) for call in session.client.call_args_list))
        finally:
            admin.run("REVOKE rds_iam FROM expiry_lambda")
            admin.run("DROP ROLE rds_iam")
            admin.close()


if __name__ == "__main__":
    unittest.main()
