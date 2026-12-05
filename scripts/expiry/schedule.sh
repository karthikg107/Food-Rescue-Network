#!/usr/bin/env bash
# Change the expiry schedule without redeploying.
#   scripts/expiry/schedule.sh demo     every minute (during the live demo)
#   scripts/expiry/schedule.sh normal   every 5 minutes (or $SCHEDULE)
#   scripts/expiry/schedule.sh off      disable the rule (stop invocations)
#   scripts/expiry/schedule.sh status
set -euo pipefail
source "$(dirname "$0")/common.sh"

case "${1:-status}" in
  demo)   aws events put-rule --name "$RULE_NAME" --schedule-expression "rate(1 minute)" --state ENABLED >/dev/null ;;
  normal) aws events put-rule --name "$RULE_NAME" --schedule-expression "$SCHEDULE" --state ENABLED >/dev/null ;;
  off)    aws events disable-rule --name "$RULE_NAME" ;;
  status) ;;
  *) echo "usage: $0 demo|normal|off|status" >&2; exit 2 ;;
esac
awsq events describe-rule --name "$RULE_NAME" --query '[Name,ScheduleExpression,State]' --output text
