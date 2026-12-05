#!/usr/bin/env python3
"""Post-deployment smoke checks; no reservations, seed resets or expiry writes."""
import argparse
import json
import os
import urllib.error
import urllib.request

import boto3

from release import require_deployment_permission, stack_outputs


def request(url, method="GET", headers=None):
    req = urllib.request.Request(url, method=method, headers=headers or {})
    try:
        response = urllib.request.urlopen(req, timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.headers, response.read().decode("utf-8", errors="replace")


def check_http(settings, fetch=request):
    origin = settings["FrontendUrl"].rstrip("/")
    api = settings["ApiBaseUrl"].rstrip("/")
    status, _, body = fetch(origin + "/")
    if status != 200 or 'id="root"' not in body:
        raise RuntimeError("The published frontend did not return the application HTML")
    status, _, body = fetch(origin + "/my-reservations")
    # S3 website hosting returns its configured error document with HTTP 404.
    if status not in (200, 404) or 'id="root"' not in body:
        raise RuntimeError("S3 deep-link fallback is not serving index.html")
    status, _, body = fetch(api + "/health")
    health = json.loads(body)
    if status != 200 or health.get("db") != "ok":
        raise RuntimeError("The public API health check did not confirm database connectivity")
    preflight = {"Origin": origin, "Access-Control-Request-Method": "POST",
                 "Access-Control-Request-Headers": "content-type,x-demo-user"}
    status, headers, _ = fetch(api + "/listings", method="OPTIONS", headers=preflight)
    if status != 204 or headers.get("Access-Control-Allow-Origin") != origin:
        raise RuntimeError("CORS does not allow the deployed frontend origin")
    allowed = {item.strip().lower() for item in headers.get("Access-Control-Allow-Headers", "").split(",")}
    if not {"content-type", "x-demo-user"} <= allowed:
        raise RuntimeError("CORS does not allow the demo identity and JSON headers")
    status, headers, _ = fetch(api + "/listings", method="OPTIONS", headers={**preflight, "Origin": "https://untrusted.invalid"})
    if headers.get("Access-Control-Allow-Origin"):
        raise RuntimeError("CORS unexpectedly allows an unrelated origin")
    print("PASS frontend, S3 deep links, public API/database health and CORS")


def check_expiry(session):
    response = session.client("lambda").invoke(FunctionName="frn-listing-expiry", Payload=b'{"dryRun":true,"source":"smoke-check"}')
    result = json.loads(response["Payload"].read())
    if response.get("FunctionError") or result.get("dryRun") is not True:
        raise RuntimeError("The expiry Lambda dry run failed; inspect CloudWatch logs")
    print("PASS expiry Lambda database connectivity (dry run; no rows changed)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stack", default=os.environ.get("STACK_NAME", "food-rescue-network"))
    args = parser.parse_args()
    session = boto3.Session()
    settings = stack_outputs(session, args.stack)
    require_deployment_permission(settings.get("DeploymentMode", "standard"), session.region_name)
    check_http(settings)
    check_expiry(session)
