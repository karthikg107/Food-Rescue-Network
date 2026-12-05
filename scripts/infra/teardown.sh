#!/usr/bin/env bash
# Destructive, course-demo cleanup. Never run this against a database you need to keep.
set -euo pipefail
# shellcheck source=scripts/infra/common.sh
source "$(dirname "$0")/common.sh"
cd "$FRN_ROOT"
aws sts get-caller-identity
echo "Deletes $STACK_NAME in $AWS_REGION, its DATABASE DATA, website files, releases and expiry resources."
if [[ "${1:-}" != --yes ]]; then
  read -r -p "Type the stack name '$STACK_NAME' to delete it: " answer
  [[ "$answer" == "$STACK_NAME" ]] || { echo 'Cancelled.'; exit 1; }
fi
frontend_bucket="$(output FrontendBucket)"
artifact_bucket="$(output ArtifactBucket)"
[[ "$frontend_bucket" != None && "$artifact_bucket" != None ]] || { echo 'Stack buckets not found.' >&2; exit 1; }
# Remove Lambda ENIs and its RDS ingress rule before CloudFormation deletes the VPC.
bash scripts/expiry/teardown.sh --yes
aws s3 rm "s3://$frontend_bucket/" --recursive
aws s3 rm "s3://$artifact_bucket/" --recursive
aws cloudformation delete-stack --stack-name "$STACK_NAME"
aws cloudformation wait stack-delete-complete --stack-name "$STACK_NAME"
# Created at bootstrap rather than by CloudFormation (SecureString).
if aws ssm get-parameter --name /frn/db/app-password --query Parameter.Name --output text >/dev/null 2>&1; then
  aws ssm delete-parameter --name /frn/db/app-password >/dev/null
fi
aws resourcegroupstaggingapi get-resources \
  --tag-filters Key=Project,Values=food-rescue-network --query 'ResourceTagMappingList[].ResourceARN'
echo 'Stack deleted. Review the resource list above and any manual RDS snapshots before finishing.'
