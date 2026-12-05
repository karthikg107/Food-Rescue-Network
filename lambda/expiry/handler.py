"""Listing-expiry Lambda for Food Rescue Network.

Invoked by an EventBridge schedule (e.g. every 5 minutes). Marks every ACTIVE or
FULLY_RESERVED listing whose pickup deadline has passed as EXPIRED and records the
run in `expiry_runs`.

Idempotent: the UPDATE only matches listings that are still bookable and past their
deadline, so a second run finds nothing to do and never touches EXPIRED, CANCELLED
or COMPLETED listings. Reservations are left as they are; providers still mark
them COLLECTED / NO_SHOW.

Event options (manual invoke):  {"dryRun": true}  -> report what would expire, change nothing.

Environment:
    DB_HOST, DB_PORT (5432), DB_NAME, DB_USER (expiry_lambda)
    DB_PASSWORD  - optional; if unset, an RDS IAM auth token is generated (AWS)
    DB_SSL       - verify (default) | require | disable (local testing only)
    DB_SSL_CA    - CA bundle path, default: global-bundle.pem shipped in the package
"""
from __future__ import annotations

import json
import logging
import os
import ssl
import time
from pathlib import Path

import pg8000.native

logger = logging.getLogger()
logger.setLevel(os.environ.get("LOG_LEVEL", "INFO"))

EXPIRE_SQL = """
UPDATE listings
   SET status = 'EXPIRED'
 WHERE status IN ('ACTIVE', 'FULLY_RESERVED')
   AND pickup_end <= now()
RETURNING id
"""

PREVIEW_SQL = """
SELECT id FROM listings
 WHERE status IN ('ACTIVE', 'FULLY_RESERVED')
   AND pickup_end <= now()
 ORDER BY id
"""

RECORD_RUN_SQL = """
INSERT INTO expiry_runs (request_id, trigger_source, expired_count, expired_listing_ids)
VALUES (:request_id, :source, :count, CAST(:ids AS BIGINT[]))
"""

DEFAULT_CA = Path(__file__).resolve().parent / "global-bundle.pem"


def _ssl_context():
    mode = os.environ.get("DB_SSL", "verify").lower()
    if mode == "disable":
        return None
    if mode == "require":
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        return ctx
    return ssl.create_default_context(cafile=os.environ.get("DB_SSL_CA", str(DEFAULT_CA)))


def _password(host: str, port: int, user: str) -> str:
    password = os.environ.get("DB_PASSWORD")
    if password:
        return password
    # IAM database auth: the token is signed locally from the function's role
    # credentials, so no network call is needed (works in a VPC without NAT).
    import boto3  # bundled in the Lambda Python runtime

    return boto3.client("rds").generate_db_auth_token(
        DBHostname=host, Port=port, DBUsername=user, Region=os.environ.get("AWS_REGION")
    )


def connect() -> pg8000.native.Connection:
    host = os.environ["DB_HOST"]
    port = int(os.environ.get("DB_PORT", "5432"))
    user = os.environ.get("DB_USER", "expiry_lambda")
    return pg8000.native.Connection(
        host=host,
        port=port,
        database=os.environ.get("DB_NAME", "foodrescue"),
        user=user,
        password=_password(host, port, user),
        ssl_context=_ssl_context(),
        timeout=10,
        application_name="frn-expiry-lambda",
    )


def expire_listings(con, request_id: str | None, source: str | None, dry_run: bool = False) -> list[int]:
    """Expire past-deadline listings in one transaction; return their IDs."""
    if dry_run:
        return sorted(row[0] for row in con.run(PREVIEW_SQL))
    con.run("BEGIN")
    try:
        ids = sorted(row[0] for row in con.run(EXPIRE_SQL))
        con.run(RECORD_RUN_SQL, request_id=request_id, source=source, count=len(ids),
                ids="{" + ",".join(str(i) for i in ids) + "}")
        con.run("COMMIT")
    except Exception:
        con.run("ROLLBACK")
        raise
    return ids


def handler(event, context):
    event = event if isinstance(event, dict) else {}
    request_id = getattr(context, "aws_request_id", None)
    source = event.get("source", "manual")
    dry_run = bool(event.get("dryRun", False))
    started = time.monotonic()

    con = connect()
    try:
        ids = expire_listings(con, request_id, source, dry_run)
    except Exception:
        logger.exception(json.dumps({"event": "expiry_failed", "requestId": request_id}))
        raise
    finally:
        con.close()

    result = {
        "event": "expiry_run",
        "dryRun": dry_run,
        "source": source,
        "expiredCount": len(ids),
        "expiredListingIds": ids,
        "durationMs": round((time.monotonic() - started) * 1000),
    }
    # One JSON line per run: easy to find with CloudWatch Logs Insights.
    logger.info(json.dumps(result))
    return result
