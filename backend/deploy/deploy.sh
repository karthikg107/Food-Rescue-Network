#!/usr/bin/env bash
# ALTERNATIVE deploy path for a hand-built instance. The team deploys with infra/
# (push to main, or scripts/infra/deploy.sh); see backend/docs/DEPLOY.md.
#
# Build and deploy the backend to EC2 from a terminal or a CI pipeline.
#
# 1. Packages the committed backend/ and db/ (git archive, so .env, node_modules
#    and local files never ship).
# 2. Uploads the artifact to S3.
# 3. Uses SSM Run Command (no SSH) to have each API instance install it, restart
#    the service and health-check it. A failed health check rolls back to the
#    previous release.
#
# Usage (from the repository root or anywhere inside it):
#   ARTIFACT_BUCKET=food-rescue-artifacts-123456789012 AWS_REGION=us-east-1 backend/deploy/deploy.sh
#
# Options (environment variables):
#   ARTIFACT_BUCKET  required  S3 bucket for build artifacts
#   AWS_REGION       required
#   INSTANCE_IDS     optional  space-separated; otherwise found by tag
#   TAG_PROJECT      optional  default food-rescue-network  (tag Project=...)
#   TAG_ROLE         optional  default api                  (tag Role=...)
#   RUN_MIGRATIONS   optional  1 = apply db/migrations on the instance before restart
#   SKIP_TESTS       optional  1 = skip `npm test` before packaging
#   API_URL          optional  public base URL to health-check after the deploy
set -euo pipefail

: "${ARTIFACT_BUCKET:?set ARTIFACT_BUCKET}"
: "${AWS_REGION:?set AWS_REGION}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"
TAG_PROJECT="${TAG_PROJECT:-food-rescue-network}"
TAG_ROLE="${TAG_ROLE:-api}"

log() { echo "[deploy] $*"; }
ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"

if [[ -n "$(git status --porcelain -- backend db)" ]]; then
  log "WARNING: uncommitted changes in backend/ or db/ are NOT deployed (only committed files ship)."
fi

SHA="$(git rev-parse --short=10 HEAD)"
VERSION="$(date -u +%Y%m%d%H%M%S)-${SHA}"

if [[ "${SKIP_TESTS:-0}" != "1" ]]; then
  log "running tests"
  ( cd backend && npm ci --no-audit --no-fund --loglevel=error && npm test )
fi

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
ARTIFACT="$WORK/backend-$VERSION.tgz"
git archive --format=tar.gz -o "$ARTIFACT" HEAD backend db
KEY="backend/releases/backend-$VERSION.tgz"
log "uploading s3://$ARTIFACT_BUCKET/$KEY ($(du -h "$ARTIFACT" | cut -f1))"
aws s3 cp "$ARTIFACT" "s3://$ARTIFACT_BUCKET/$KEY" --only-show-errors

if [[ -z "${INSTANCE_IDS:-}" ]]; then
  INSTANCE_IDS="$(aws ec2 describe-instances \
    --filters "Name=tag:Project,Values=$TAG_PROJECT" "Name=tag:Role,Values=$TAG_ROLE" "Name=instance-state-name,Values=running" \
    --query 'Reservations[].Instances[].InstanceId' --output text)"
fi
[[ -n "$INSTANCE_IDS" && "$INSTANCE_IDS" != "None" ]] || { echo "no running instances tagged Project=$TAG_PROJECT Role=$TAG_ROLE" >&2; exit 1; }
log "target instances: $INSTANCE_IDS"

# Commands run on the instance as root. Values are checked above or formatted
# by us (bucket/key/version), so they are safe to interpolate.
[[ "$ARTIFACT_BUCKET" =~ ^[a-z0-9.-]+$ ]] || { echo "bad bucket name" >&2; exit 1; }
REMOTE=$(cat <<EOF
set -euo pipefail
tmp=\$(mktemp -d)
trap 'rm -rf "\$tmp"' EXIT
aws s3 cp "s3://$ARTIFACT_BUCKET/$KEY" "\$tmp/a.tgz" --only-show-errors
mkdir "\$tmp/x" && tar -xzf "\$tmp/a.tgz" -C "\$tmp/x" backend/deploy/remote-install.sh
RUN_MIGRATIONS=${RUN_MIGRATIONS:-0} bash "\$tmp/x/backend/deploy/remote-install.sh" "\$tmp/a.tgz" "$VERSION"
EOF
)
PARAMS="$(node -e 'console.log(JSON.stringify({commands: [process.argv[1]], executionTimeout: ["900"]}))' "$REMOTE")"

# shellcheck disable=SC2086
CMD_ID="$(aws ssm send-command \
  --document-name AWS-RunShellScript \
  --comment "food-rescue-api deploy $VERSION" \
  --instance-ids $INSTANCE_IDS \
  --parameters "$PARAMS" \
  --query 'Command.CommandId' --output text)"
log "SSM command $CMD_ID sent; waiting"

FAILED=0
for id in $INSTANCE_IDS; do
  # Poll up to ~15 minutes (the built-in `aws ssm wait` gives up after ~100s).
  STATUS=Pending
  for _ in $(seq 1 180); do
    STATUS="$(aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$id" \
      --query Status --output text 2>/dev/null || echo Pending)"
    case "$STATUS" in Pending|InProgress|Delayed) sleep 5 ;; *) break ;; esac
  done
  echo "----- $id: $STATUS -----"
  aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$id" \
    --query '[StandardOutputContent, StandardErrorContent]' --output text
  [[ "$STATUS" == "Success" ]] || FAILED=1
done
[[ "$FAILED" == "0" ]] || { log "deploy FAILED (see output above)"; exit 1; }

if [[ -n "${API_URL:-}" ]]; then
  log "public health check: $API_URL/health"
  curl -fsS -m 10 "${API_URL%/}/health"; echo
fi
log "deployed $VERSION"
