#!/usr/bin/env bash
# Invoke the expiry Lambda now (instead of waiting for the schedule).
#   scripts/expiry/invoke.sh            expire past-deadline listings
#   scripts/expiry/invoke.sh --dry-run  only report what would expire
set -euo pipefail
source "$(dirname "$0")/common.sh"
mkdir -p "$BUILD_DIR" && cd "$BUILD_DIR"

PAYLOAD='{"source":"manual"}'
[[ "${1:-}" == "--dry-run" ]] && PAYLOAD='{"source":"manual","dryRun":true}'

awsq lambda invoke --function-name "$FUNCTION_NAME" --cli-binary-format raw-in-base64-out \
  --payload "$PAYLOAD" --log-type Tail --query '[StatusCode,FunctionError]' --output text invoke-out.json
echo "Result:"; cat invoke-out.json; echo
