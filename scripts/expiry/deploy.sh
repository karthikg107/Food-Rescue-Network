#!/usr/bin/env bash
# Create or update the listing-expiry Lambda and its EventBridge schedule.
# Idempotent: safe to re-run after any code or config change.
#
# Prerequisites
#   - RDS instance exists with IAM database authentication enabled
#     (create/modify-db-instance --enable-iam-database-authentication)
#   - db migrations applied (V003 creates the expiry_lambda database login)
#   - scripts/expiry/package.sh has built lambda/expiry/build/expiry.zip
#
# Usage:  scripts/expiry/deploy.sh            (settings from env or expiry.env)
set -euo pipefail
source "$(dirname "$0")/common.sh"
: "${DB_INSTANCE_ID:?Set DB_INSTANCE_ID to the RDS instance identifier}"
[[ -f "$BUILD_DIR/expiry.zip" ]] || { echo "Run scripts/expiry/package.sh first" >&2; exit 1; }
cd "$BUILD_DIR"   # file:// paths below are relative to this folder

ACCOUNT_ID=$(awsq sts get-caller-identity --query Account --output text)
TAGS_KV="Project=$PROJECT_TAG,Component=listing-expiry"

log "Looking up RDS instance $DB_INSTANCE_ID"
read -r DB_HOST DB_PORT DB_RESOURCE_ID DB_VPC_ID DB_SG_ID IAM_AUTH < <(awsq rds describe-db-instances \
  --db-instance-identifier "$DB_INSTANCE_ID" \
  --query 'DBInstances[0].[Endpoint.Address,Endpoint.Port,DbiResourceId,DBSubnetGroup.VpcId,VpcSecurityGroups[0].VpcSecurityGroupId,IAMDatabaseAuthenticationEnabled]' \
  --output text)
echo "host=$DB_HOST port=$DB_PORT vpc=$DB_VPC_ID db-sg=$DB_SG_ID iam-auth=$IAM_AUTH"
if [[ "$IAM_AUTH" != "True" ]]; then
  echo "ERROR: IAM database authentication is off for $DB_INSTANCE_ID. Enable it with:" >&2
  echo "  aws rds modify-db-instance --db-instance-identifier $DB_INSTANCE_ID --enable-iam-database-authentication --apply-immediately" >&2
  exit 1
fi
if [[ -z "${LAMBDA_SUBNET_IDS:-}" ]]; then
  LAMBDA_SUBNET_IDS=$(awsq rds describe-db-instances --db-instance-identifier "$DB_INSTANCE_ID" \
    --query 'DBInstances[0].DBSubnetGroup.Subnets[].SubnetIdentifier' --output text | tr '\t' ',')
fi

log "IAM role $ROLE_NAME"
if ! aws iam get-role --role-name "$ROLE_NAME" >/dev/null 2>&1; then
  cat > trust.json <<'JSON'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}
JSON
  aws iam create-role --role-name "$ROLE_NAME" --assume-role-policy-document file://trust.json \
    --description "Food Rescue Network listing-expiry Lambda" \
    --tags Key=Project,Value="$PROJECT_TAG" Key=Component,Value=listing-expiry >/dev/null
  echo "created"
fi
# Logs + VPC network interfaces (AWS managed policy).
aws iam attach-role-policy --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole
# Connect to this one database as this one database user, nothing else.
cat > rds-connect.json <<JSON
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"rds-db:connect",
 "Resource":"arn:aws:rds-db:$AWS_REGION:$ACCOUNT_ID:dbuser:$DB_RESOURCE_ID/$DB_USER"}]}
JSON
aws iam put-role-policy --role-name "$ROLE_NAME" --policy-name rds-connect-expiry-user \
  --policy-document file://rds-connect.json
ROLE_ARN=$(awsq iam get-role --role-name "$ROLE_NAME" --query Role.Arn --output text)

log "Security group $LAMBDA_SG_NAME"
if [[ -z "${LAMBDA_SG_ID:-}" ]]; then
  LAMBDA_SG_ID=$(awsq ec2 describe-security-groups \
    --filters Name=group-name,Values="$LAMBDA_SG_NAME" Name=vpc-id,Values="$DB_VPC_ID" \
    --query 'SecurityGroups[0].GroupId' --output text)
  if [[ "$LAMBDA_SG_ID" == "None" ]]; then
    LAMBDA_SG_ID=$(awsq ec2 create-security-group --group-name "$LAMBDA_SG_NAME" \
      --description "FRN expiry Lambda (egress to RDS only needed)" --vpc-id "$DB_VPC_ID" \
      --tag-specifications "ResourceType=security-group,Tags=[{Key=Project,Value=$PROJECT_TAG},{Key=Component,Value=listing-expiry}]" \
      --query GroupId --output text)
    echo "created $LAMBDA_SG_ID"
  fi
fi
# Let the Lambda (and only the Lambda's SG) reach the database port.
if aws ec2 authorize-security-group-ingress --group-id "$DB_SG_ID" \
     --ip-permissions "IpProtocol=tcp,FromPort=$DB_PORT,ToPort=$DB_PORT,UserIdGroupPairs=[{GroupId=$LAMBDA_SG_ID,Description=frn-expiry-lambda}]" \
     >/dev/null 2>err.txt; then
  echo "allowed $LAMBDA_SG_ID -> $DB_SG_ID:$DB_PORT"
elif grep -q InvalidPermission.Duplicate err.txt; then
  echo "DB ingress rule already present"
else
  cat err.txt >&2; exit 1
fi

log "Log group $LOG_GROUP (retention $LOG_RETENTION_DAYS days)"
aws logs create-log-group --log-group-name "$LOG_GROUP" --tags "$TAGS_KV" 2>/dev/null || true
aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days "$LOG_RETENTION_DAYS"

ENV_VARS="Variables={DB_HOST=$DB_HOST,DB_PORT=$DB_PORT,DB_NAME=$DB_NAME,DB_USER=$DB_USER,DB_SSL=verify}"
VPC_CFG="SubnetIds=$LAMBDA_SUBNET_IDS,SecurityGroupIds=$LAMBDA_SG_ID"

log "Lambda function $FUNCTION_NAME"
if aws lambda get-function --function-name "$FUNCTION_NAME" >/dev/null 2>&1; then
  aws lambda update-function-code --function-name "$FUNCTION_NAME" --zip-file fileb://expiry.zip >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FUNCTION_NAME"
  aws lambda update-function-configuration --function-name "$FUNCTION_NAME" \
    --runtime "$LAMBDA_RUNTIME" --handler handler.handler --role "$ROLE_ARN" \
    --timeout 30 --memory-size 128 --environment "$ENV_VARS" --vpc-config "$VPC_CFG" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FUNCTION_NAME"
  echo "updated"
else
  # A brand-new role takes a few seconds before Lambda can assume it.
  for attempt in 1 2 3 4 5 6; do
    if aws lambda create-function --function-name "$FUNCTION_NAME" \
         --runtime "$LAMBDA_RUNTIME" --handler handler.handler --role "$ROLE_ARN" \
         --zip-file fileb://expiry.zip --timeout 30 --memory-size 128 \
         --environment "$ENV_VARS" --vpc-config "$VPC_CFG" \
         --tags "$TAGS_KV" >/dev/null 2>err.txt; then
      break
    fi
    grep -q "cannot be assumed\|InvalidParameterValueException" err.txt && [[ $attempt -lt 6 ]] || { cat err.txt >&2; exit 1; }
    echo "role not ready yet, retrying ($attempt)..."; sleep 10
  done
  aws lambda wait function-active-v2 --function-name "$FUNCTION_NAME"
  echo "created"
fi
FUNCTION_ARN=$(awsq lambda get-function --function-name "$FUNCTION_NAME" --query Configuration.FunctionArn --output text)

log "EventBridge rule $RULE_NAME ($SCHEDULE)"
RULE_ARN=$(awsq events put-rule --name "$RULE_NAME" --schedule-expression "$SCHEDULE" --state ENABLED \
  --description "Expire past-deadline Food Rescue listings" \
  --tags Key=Project,Value="$PROJECT_TAG" Key=Component,Value=listing-expiry \
  --query RuleArn --output text)
aws lambda add-permission --function-name "$FUNCTION_NAME" --statement-id eventbridge-expiry-schedule \
  --action lambda:InvokeFunction --principal events.amazonaws.com --source-arn "$RULE_ARN" \
  >/dev/null 2>&1 || echo "invoke permission already present"
aws events put-targets --rule "$RULE_NAME" --targets "Id=expiry-lambda,Arn=$FUNCTION_ARN" >/dev/null

rm -f err.txt
log "Deployed. Try:  scripts/expiry/invoke.sh --dry-run   and   scripts/expiry/logs.sh"
