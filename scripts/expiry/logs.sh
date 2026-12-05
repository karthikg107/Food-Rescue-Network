#!/usr/bin/env bash
# Show recent expiry Lambda logs from CloudWatch.
#   scripts/expiry/logs.sh            last 30 minutes
#   scripts/expiry/logs.sh 2h         last 2 hours
#   scripts/expiry/logs.sh 10m -f     follow live
set -euo pipefail
source "$(dirname "$0")/common.sh"
SINCE="${1:-30m}"; shift || true
aws logs tail "$LOG_GROUP" --since "$SINCE" --format short "$@"
