#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${FRN_PYTHON:=python3}"
cfn-lint infra/stack.yaml infra/student-expiry.yaml
find scripts frontend/scripts infra/ec2 backend -name '*.sh' -not -path '*/node_modules/*' -print0 | xargs -0 -n1 bash -n
shellcheck scripts/infra/*.sh infra/ec2/*.sh backend/install.sh backend/start.sh
"$FRN_PYTHON" -m unittest discover -s infra/tests -v
"$FRN_PYTHON" lambda/expiry/tests/test_handler.py -v
