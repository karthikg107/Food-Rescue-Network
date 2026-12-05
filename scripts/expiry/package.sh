#!/usr/bin/env bash
# Build lambda/expiry/build/expiry.zip: handler + pg8000 + RDS CA bundle.
# Needs only python3 (pip) and curl; no AWS credentials.
set -euo pipefail
LAMBDA_SRC="$(cd "$(dirname "$0")/../../lambda/expiry" && pwd)"
PY="$(command -v python3 || command -v python)"

cd "$LAMBDA_SRC"
rm -rf build
mkdir -p build/pkg

"$PY" -m pip install --quiet --no-compile --target build/pkg -r requirements.txt
cp handler.py build/pkg/
# Amazon RDS CA bundle so the function verifies the database certificate.
curl -fsSL -o build/pkg/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

(cd build/pkg && "$PY" -c '
import os, zipfile
with zipfile.ZipFile("../expiry.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk("."):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p, ".").replace(os.sep, "/"))
')
echo "Built $LAMBDA_SRC/build/expiry.zip ($(wc -c < build/expiry.zip) bytes)"
