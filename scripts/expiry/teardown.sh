#!/usr/bin/env bash
# Remove everything deploy.sh created, by exact name only (no wildcards, nothing
# else in the account is touched). Safe to re-run; missing pieces are skipped.
#   scripts/expiry/teardown.sh [--yes]
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo "Will delete in $AWS_REGION: rule $RULE_NAME, function $FUNCTION_NAME, log group $LOG_GROUP,"
echo "role $ROLE_NAME, security group $LAMBDA_SG_NAME and its ingress rule on the DB security group."
if [[ "${1:-}" != "--yes" ]]; then
  read -r -p "Type 'delete' to continue: " answer
  [[ "$answer" == "delete" ]] || { echo "Cancelled."; exit 1; }
fi

try() { "$@" >/dev/null 2>&1 && echo "  ok: ${*:2:2}" || echo "  skip (not found): ${*:2:2}"; }

log "EventBridge"
try aws events remove-targets --rule "$RULE_NAME" --ids expiry-lambda
try aws events delete-rule --name "$RULE_NAME"

log "Lambda + logs"
try aws lambda delete-function --function-name "$FUNCTION_NAME"
try aws logs delete-log-group --log-group-name "$LOG_GROUP"

log "IAM"
try aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name rds-connect-expiry-user
try aws iam detach-role-policy --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole
try aws iam delete-role --role-name "$ROLE_NAME"

log "Security group"
SG_ID=$(awsq ec2 describe-security-groups --filters Name=group-name,Values="$LAMBDA_SG_NAME" \
  --query 'SecurityGroups[0].GroupId' --output text)
if [[ "$SG_ID" != "None" ]]; then
  # Remove any rule that references our SG (the DB ingress rule) before deleting it.
  for DB_SG in $(awsq ec2 describe-security-groups --filters Name=ip-permission.group-id,Values="$SG_ID" \
                   --query 'SecurityGroups[].GroupId' --output text); do
    for PORT in $(awsq ec2 describe-security-groups --group-ids "$DB_SG" \
        --query "SecurityGroups[0].IpPermissions[?UserIdGroupPairs[?GroupId=='$SG_ID']].FromPort" --output text); do
      try aws ec2 revoke-security-group-ingress --group-id "$DB_SG" \
        --ip-permissions "IpProtocol=tcp,FromPort=$PORT,ToPort=$PORT,UserIdGroupPairs=[{GroupId=$SG_ID}]"
    done
  done
  if ! aws ec2 delete-security-group --group-id "$SG_ID" 2>/dev/null; then
    echo "  $SG_ID still in use: Lambda network interfaces can take up to ~20 minutes to release."
    echo "  Re-run this script later to finish."
    exit 1
  fi
  echo "  ok: deleted $SG_ID"
else
  echo "  skip (not found): $LAMBDA_SG_NAME"
fi
log "Expiry resources removed."
