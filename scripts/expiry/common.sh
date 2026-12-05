# Shared settings for the expiry Lambda scripts. Sourced, not executed.
# Override any value with an environment variable or scripts/expiry/expiry.env
# (copy expiry.env.example; expiry.env is git-ignored).

EXPIRY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$EXPIRY_DIR/../.." && pwd)"
LAMBDA_SRC="$REPO_ROOT/lambda/expiry"
BUILD_DIR="$LAMBDA_SRC/build"

if [[ -f "$EXPIRY_DIR/expiry.env" ]]; then
  # shellcheck disable=SC1091
  source "$EXPIRY_DIR/expiry.env"
fi

: "${PROJECT_TAG:=food-rescue-network}"
: "${FUNCTION_NAME:=frn-listing-expiry}"
: "${ROLE_NAME:=frn-expiry-lambda-role}"
: "${RULE_NAME:=frn-listing-expiry-schedule}"
: "${LAMBDA_SG_NAME:=frn-expiry-lambda-sg}"
: "${SCHEDULE:=rate(5 minutes)}"
: "${LOG_RETENTION_DAYS:=7}"
: "${LAMBDA_RUNTIME:=python3.13}"
: "${DB_NAME:=foodrescue}"
: "${DB_USER:=expiry_lambda}"
LOG_GROUP="/aws/lambda/$FUNCTION_NAME"

command -v aws >/dev/null || { echo "AWS CLI v2 not found on PATH" >&2; exit 1; }
: "${AWS_REGION:?Set AWS_REGION (e.g. export AWS_REGION=us-east-1)}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""

# Run the AWS CLI and strip Windows carriage returns from text output.
awsq() { aws "$@" | tr -d '\r'; }

log() { printf '\n==> %s\n' "$*"; }
