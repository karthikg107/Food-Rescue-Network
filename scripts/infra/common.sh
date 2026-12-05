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
: "${DEPLOYMENT_MODE:=student}"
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
require_usage_approval() {
  case "$DEPLOYMENT_MODE" in
    student)
      [[ "$AWS_REGION" == us-east-1 ]] || { echo 'Student sandbox requires us-east-1.' >&2; return 1; }
      [[ "${FRN_ALLOW_LAB_USAGE:-0}" == 1 ]] || {
        echo 'Deployment is disabled: school-funded lab usage has not been approved. No resources created.' >&2
        return 1
      }
      ;;
    standard)
      [[ "${FRN_ALLOW_BILLABLE_AWS:-0}" == 1 ]] || {
        echo 'Deployment is disabled: billable AWS usage has not been approved. No resources created.' >&2
        return 1
      }
      ;;
    *) echo "Unknown deployment mode: $DEPLOYMENT_MODE" >&2; return 1 ;;
  esac
  export FRN_ALLOW_LAB_USAGE FRN_ALLOW_BILLABLE_AWS
}
output() {
  aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue | [0]" --output text
}
