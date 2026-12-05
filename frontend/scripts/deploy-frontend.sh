#!/usr/bin/env bash
# Build the frontend and upload it to the project's S3 bucket.
#
# Usage (from the frontend/ folder):
#   FRONTEND_BUCKET=<bucket-name> VITE_API_BASE_URL=http://<api-host>:<port> ./scripts/deploy-frontend.sh
#
# Optional:
#   AWS_REGION / AWS_PROFILE   standard AWS CLI settings
#   ALLOW_MOCK_DEPLOY=1        deploy with the in-browser demo data instead of a real API
#   SKIP_INSTALL=1             reuse node_modules (e.g. in a pipeline step that already installed)
#
# The bucket is created by the infrastructure scripts, not here. For page
# refreshes on routes like /listings/123 to work, the bucket's static website
# hosting must use index.html as both the index and the error document.

set -euo pipefail
cd "$(dirname "$0")/.."

: "${FRONTEND_BUCKET:?Set FRONTEND_BUCKET to the S3 bucket name for the site}"

if [[ -z "${VITE_API_BASE_URL:-}" && "${ALLOW_MOCK_DEPLOY:-}" != "1" ]]; then
  echo "VITE_API_BASE_URL is empty, so the site would run on demo data only." >&2
  echo "Set it to the backend URL, or set ALLOW_MOCK_DEPLOY=1 if that is intended." >&2
  exit 1
fi
if [[ -n "${VITE_API_BASE_URL:-}" ]]; then
  export VITE_USE_MOCK_API=false
fi

echo "==> AWS identity"
aws sts get-caller-identity --query Arn --output text

echo "==> Installing dependencies"
if [[ "${SKIP_INSTALL:-}" != "1" ]]; then
  npm ci
fi

echo "==> Testing"
npm test

echo "==> Building"
npm run build

echo "==> Uploading hashed assets (cached for a year)"
aws s3 sync dist/ "s3://${FRONTEND_BUCKET}/" \
  --delete \
  --exclude index.html \
  --cache-control "public, max-age=31536000, immutable"

echo "==> Uploading index.html (always revalidated)"
aws s3 cp dist/index.html "s3://${FRONTEND_BUCKET}/index.html" \
  --cache-control "no-cache" \
  --content-type "text/html; charset=utf-8"

echo "==> Done"
echo "Files in s3://${FRONTEND_BUCKET}:"
aws s3 ls "s3://${FRONTEND_BUCKET}/" --recursive --summarize | tail -2
