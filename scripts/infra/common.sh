#!/usr/bin/env bash
# Shared infrastructure settings. Local secrets and settings are ignored by git.
INFRA_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FRN_ROOT="$(cd "$INFRA_SCRIPT_DIR/../.." && pwd)"
export FRN_ROOT
if [[ -f "$INFRA_SCRIPT_DIR/infra.env" ]]; then
  # shellcheck source=/dev/null
  source "$INFRA_SCRIPT_DIR/infra.env"
fi
: "${STACK_NAME:=food-rescue-network}"
: "${GITHUB_REPOSITORY:=karthikg107/Food-Rescue-Network}"
: "${GITHUB_BRANCH:=main}"
: "${ALARM_EMAIL:=}"
: "${DATABASE_ENGINE_VERSION:=16.16}"
: "${EXISTING_GITHUB_OIDC_PROVIDER_ARN:=}"
: "${AWS_REGION:?Set AWS_REGION or copy scripts/infra/infra.env.example to infra.env}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=""
if [[ -n "${AWS_PROFILE:-}" ]]; then export AWS_PROFILE; fi
command -v aws >/dev/null || { echo 'Install the AWS CLI first.' >&2; exit 1; }
FRN_PYTHON="${FRN_PYTHON:-python3}"
output() {
  aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
