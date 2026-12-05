#!/usr/bin/env bash
# Provision AWS resources, bootstrap the database on EC2, and create expiry scheduling.
set -euo pipefail
# shellcheck source=scripts/infra/common.sh
source "$(dirname "$0")/common.sh"
cd "$FRN_ROOT"
command -v npm >/dev/null || { echo 'Install Node.js 22.12+ and npm first.' >&2; exit 1; }
"$FRN_PYTHON" -c 'import boto3' || { echo 'Install boto3 in FRN_PYTHON first.' >&2; exit 1; }
aws sts get-caller-identity
aws cloudformation validate-template --template-body file://infra/stack.yaml >/dev/null
aws cloudformation deploy --stack-name "$STACK_NAME" --template-file infra/stack.yaml \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides \
    "GitHubRepository=$GITHUB_REPOSITORY" "GitHubBranch=$GITHUB_BRANCH" \
    "AlarmEmail=$ALARM_EMAIL" "ExistingGitHubOidcProviderArn=$EXISTING_GITHUB_OIDC_PROVIDER_ARN" \
    "DatabaseEngineVersion=$DATABASE_ENGINE_VERSION" \
  --tags Project=food-rescue-network Owner=Dereck \
  --no-fail-on-empty-changeset
"$FRN_PYTHON" scripts/infra/release.py --stack "$STACK_NAME"
DB_INSTANCE_ID="$(output DatabaseInstanceId)"
LAMBDA_SUBNET_IDS="$(output PrivateSubnetIds)"
export DB_INSTANCE_ID LAMBDA_SUBNET_IDS
bash scripts/expiry/package.sh
bash scripts/expiry/deploy.sh
FRONTEND_BUCKET="$(output FrontendBucket)"
export FRONTEND_BUCKET
if [[ -f backend/start.sh ]]; then
  VITE_API_BASE_URL="$(output ApiBaseUrl)" bash frontend/scripts/deploy-frontend.sh
else
  echo 'Backend absent: publishing the frontend in labeled demo mode.'
  VITE_API_BASE_URL='' VITE_USE_MOCK_API=true ALLOW_MOCK_DEPLOY=1 bash frontend/scripts/deploy-frontend.sh
fi
"$FRN_PYTHON" scripts/infra/release.py --stack "$STACK_NAME" --outputs
echo 'AWS infrastructure deployed. Configure the GitHub variables listed in infra/README.md.'
