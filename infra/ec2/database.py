"""Root-only database bootstrap on EC2; credentials never appear in command output."""
import json
import os
import secrets
import ssl
import subprocess
import sys
from pathlib import Path

import boto3
import pg8000.native

PARAMETER = "/frn/db/app-password"


def config():
    return json.loads(Path("/etc/frn/config.json").read_text())


def stored_password(ssm, name, stack=None):
    try:
        return ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]
    except ssm.exceptions.ParameterNotFound:
        password = secrets.token_urlsafe(36)
        ssm.put_parameter(
            Name=name, Value=password, Type="SecureString", Overwrite=False,
            Tags=[{"Key": "Project", "Value": "food-rescue-network"}]
                 + ([{"Key": "StackName", "Value": stack}] if stack else []),
        )
        return password


def app_password(ssm, stack=None):
    return stored_password(ssm, PARAMETER, stack)


def administrator(settings, session):
    if settings.get("DeploymentMode") == "student":
        password = session.client("ssm").get_parameter(
            Name=settings["MasterPasswordParameter"], WithDecryption=True
        )["Parameter"]["Value"]
        return {"username": "frn_admin", "password": password}
    return json.loads(session.client("secretsmanager").get_secret_value(
        SecretId=settings["DatabaseSecretArn"]
    )["SecretString"])


def configure_student_expiry(con, settings, session):
    password = stored_password(session.client("ssm"), settings["ExpiryPasswordParameter"], settings.get("StackName"))
    # V003 grants rds_iam on RDS. Its membership overrides password authentication.
    # Student LabRole cannot be given a custom rds-db:connect policy, so use the
    # same restricted DB role with a dedicated generated password instead.
    con.run("""DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam') THEN
            REVOKE rds_iam FROM expiry_lambda;
        END IF;
    END $$""")
    statement = con.run("SELECT format('ALTER ROLE expiry_lambda PASSWORD %L', CAST(:password AS text))", password=password)[0][0]
    con.run(statement)


def environment(settings, password):
    return {
        "DB_HOST": settings["DatabaseHost"], "DB_PORT": "5432", "DB_NAME": "foodrescue",
        "DB_USER": "frn_app", "DB_PASSWORD": password, "DB_SSL": "verify",
        "DB_SSL_CA": "/etc/frn/global-bundle.pem", "PORT": "8080", "HOST": "127.0.0.1",
        "CORS_ORIGINS": settings["FrontendUrl"], "AWS_REGION": settings["Region"],
        "NODE_ENV": "production",
    }


def bootstrap(release, settings, session):
    secret = administrator(settings, session)
    env = environment(settings, secret["password"])
    env["DB_USER"] = secret["username"]
    subprocess.run(
        [sys.executable, str(Path(release) / "db/dbtool.py"), "migrate"],
        env={**os.environ, **env}, check=True,
    )
    con = pg8000.native.Connection(
        host=env["DB_HOST"], port=int(env["DB_PORT"]), database=env["DB_NAME"], user=env["DB_USER"],
        password=env["DB_PASSWORD"], ssl_context=ssl.create_default_context(cafile=env["DB_SSL_CA"]),
        timeout=15,
    )
    try:
        password = app_password(session.client("ssm"), settings.get("StackName"))
        con.run("BEGIN")
        con.run("""DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'frn_app') THEN
                CREATE ROLE frn_app LOGIN;
            END IF;
        END $$""")
        # Quote the generated password through PostgreSQL, never string interpolation.
        statement = con.run("SELECT format('ALTER ROLE frn_app PASSWORD %L', CAST(:password AS text))", password=password)[0][0]
        con.run(statement)
        con.run("GRANT CONNECT ON DATABASE foodrescue TO frn_app")
        con.run("GRANT USAGE ON SCHEMA public TO frn_app")
        con.run("GRANT SELECT, INSERT, UPDATE, DELETE ON locations, users, listings, reservations TO frn_app")
        con.run("GRANT SELECT ON v_active_listings, v_impact_totals TO frn_app")
        con.run("GRANT USAGE, SELECT ON SEQUENCE locations_id_seq, users_id_seq, listings_id_seq, reservations_id_seq TO frn_app")
        if settings.get("DeploymentMode") == "student":
            configure_student_expiry(con, settings, session)
        con.run("COMMIT")
    except Exception:
        con.run("ROLLBACK")
        raise
    finally:
        con.close()
    print("Migrations applied; application database role configured. Demo data was not reset.")


def write_environment(settings, session):
    password = session.client("ssm").get_parameter(Name=PARAMETER, WithDecryption=True)["Parameter"]["Value"]
    values = environment(settings, password)
    path = Path("/run/frn/api.env")
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # json quotes are compatible with systemd EnvironmentFile for these values.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as stream:
        for key, value in values.items():
            stream.write(f"{key}={json.dumps(value)}\n")


if __name__ == "__main__":
    settings = config()
    session = boto3.Session(region_name=settings["Region"])
    if sys.argv[1] == "bootstrap":
        bootstrap(sys.argv[2], settings, session)
    elif sys.argv[1] == "environment":
        write_environment(settings, session)
    else:
        raise SystemExit("Expected bootstrap RELEASE or environment")
