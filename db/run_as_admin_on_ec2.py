"""Run db/dbtool.py on the API's EC2 instance as the RDS administrator.

Why: the API's own database role (frn_app) can read and write the app tables but
cannot TRUNCATE them or touch expiry_runs, so `dbtool.py seed` (which reloads the
demo data) must run as the administrator. The password is in Secrets Manager for
standard accounts or SSM SecureString for student labs. This script fetches it
with the instance role and passes it to dbtool.py
through the environment only, so it never appears on screen, in shell history or
in a file.

Run as root on the instance (the settings file is root-only), with the infra venv,
which already has boto3 and pg8000:

    sudo /opt/frn/infra-venv/bin/python /opt/frn/current/db/run_as_admin_on_ec2.py seed --yes
    sudo /opt/frn/infra-venv/bin/python /opt/frn/current/db/run_as_admin_on_ec2.py check
    sudo /opt/frn/infra-venv/bin/python /opt/frn/current/db/run_as_admin_on_ec2.py impact

Any dbtool.py command works (migrate, status, seed, run FILE, check, impact).
Settings come from /etc/frn/config.json, written by infra/ec2/setup.sh.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

CONFIG = Path(os.environ.get("FRN_CONFIG", "/etc/frn/config.json"))
CA_BUNDLE = os.environ.get("FRN_DB_SSL_CA", "/etc/frn/global-bundle.pem")
DBTOOL = Path(__file__).resolve().with_name("dbtool.py")


def admin_environment(settings, secrets_client=None, ssm_client=None):
    if settings.get("DeploymentMode") == "student":
        secret = {"username": "frn_admin", "password": ssm_client.get_parameter(
            Name=settings["MasterPasswordParameter"], WithDecryption=True
        )["Parameter"]["Value"]}
    else:
        secret = json.loads(secrets_client.get_secret_value(SecretId=settings["DatabaseSecretArn"])["SecretString"])
    return {
        "DB_HOST": settings["DatabaseHost"],
        "DB_PORT": "5432",
        "DB_NAME": "foodrescue",
        "DB_USER": secret["username"],
        "DB_PASSWORD": secret["password"],
        "DB_SSL": os.environ.get("FRN_DB_SSL", "verify"),  # override only for local tests
        "DB_SSL_CA": CA_BUNDLE,
    }


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0 if argv else 2
    if not CONFIG.exists():
        print(f"{CONFIG} not found: run this on the API's EC2 instance, as root (sudo).", file=sys.stderr)
        return 1
    import boto3  # in /opt/frn/infra-venv

    settings = json.loads(CONFIG.read_text())
    session = boto3.Session(region_name=settings["Region"])
    if settings.get("DeploymentMode") == "student":
        database_env = admin_environment(settings, ssm_client=session.client("ssm"))
    else:
        database_env = admin_environment(settings, secrets_client=session.client("secretsmanager"))
    env = {**os.environ, **database_env}
    return subprocess.run([sys.executable, str(DBTOOL), *argv], env=env, check=False).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
