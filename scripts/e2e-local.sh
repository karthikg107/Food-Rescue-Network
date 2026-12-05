#!/usr/bin/env bash
# End-to-end integration run on your machine, with Docker only (no AWS, no local
# Node/Python/Postgres needed). It walks the demo checklist (docs/demo-checklist.md)
# through every layer we own:
#
#   1. Postgres 16 (same major version as RDS)
#   2. db/dbtool.py migrate + seed + check + impact   (Python, like on the laptop/bastion)
#   3. backend API test suite, then the API server (port 8080) against that database
#   4. frontend unit tests, type check + build, and the contract test that drives
#      the real API through the frontend's own HTTP client
#   5. the expiry Lambda handler, signed in as the least-privilege expiry_lambda role
#   6. dbtool check / impact again: all checks PASS, expired portions 11 -> 20
#   7. the demo-day helper scripts/demo/short-lived-listing.sh against the API
#
# Usage:  scripts/e2e-local.sh          (from the repo root, in Git Bash / Linux / macOS)
# Everything runs in throwaway containers on a private Docker network; nothing is
# published on host ports and everything is removed at the end.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
command -v cygpath >/dev/null 2>&1 && ROOT="$(cygpath -m "$ROOT")"   # Windows: C:/... for docker -v
export MSYS_NO_PATHCONV=1                                            # Git Bash: don't rewrite /paths

RUN_ID="frn-e2e-$$"
NET="$RUN_ID"; DB="$RUN_ID-db"; PY="$RUN_ID-py"; NODE="$RUN_ID-node"
DB_PASSWORD=localdev            # throwaway, this container only
LAMBDA_PASSWORD=lambda-localdev # throwaway; on RDS the Lambda uses IAM auth, no password

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
cleanup() {
  docker rm -f "$DB" "$PY" "$NODE" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

step "Start Postgres 16"
docker network create "$NET" >/dev/null
docker run -d --name "$DB" --network "$NET" \
  -e POSTGRES_DB=foodrescue -e POSTGRES_USER=foodrescue -e POSTGRES_PASSWORD="$DB_PASSWORD" \
  postgres:16 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$DB" pg_isready -q -U foodrescue -d foodrescue 2>/dev/null && break
  sleep 1
done
docker exec "$DB" pg_isready -U foodrescue -d foodrescue

# Long-lived tool containers with a private copy of the repo (the mount is read-only).
docker run -d --name "$PY" --network "$NET" -v "$ROOT:/src:ro" \
  -e DB_HOST="$DB" -e DB_PASSWORD="$DB_PASSWORD" -e PYTHONDONTWRITEBYTECODE=1 \
  python:3.13-slim sleep infinity >/dev/null
docker run -d --name "$NODE" --network "$NET" -u node -v "$ROOT:/src:ro" \
  node:22 sleep infinity >/dev/null
py()   { docker exec -w /work "$PY" "$@"; }
node() { docker exec "$NODE" bash -o pipefail -c "$*"; }

docker exec "$PY" sh -c 'mkdir -p /work && cd /src && tar --exclude=node_modules --exclude=.git -cf - . | tar -xf - -C /work'
docker exec "$PY" pip install -q --root-user-action=ignore -r /work/lambda/expiry/requirements.txt
node 'mkdir -p /tmp/w && cd /src && tar --exclude=node_modules --exclude=.git -cf - . | tar -xf - -C /tmp/w'

step "Database: migrate (twice: second run must be a no-op), seed, check, impact"
py python db/dbtool.py migrate
py python db/dbtool.py migrate
py python db/dbtool.py seed --yes
if py python db/dbtool.py check; then
  echo "expected stale_active_listing to FAIL before the first expiry run" >&2; exit 1
fi
echo "(the stale_active_listing failure above is expected: listing 7 waits for the expiry job)"

step "Expiry Lambda unit tests"
py python lambda/expiry/tests/test_handler.py

step "Backend: install and run the API test suite"
# The glob is double-quoted inside the single-quoted command so node, not the shell, expands it.
node 'cd /tmp/w/backend && npm ci --no-audit --no-fund --loglevel=error && node --test --test-concurrency=1 "test/*.test.js" 2>&1 | tail -n 12'

step "Backend: start the API on the seeded database"
node "cd /tmp/w/backend && (DB_HOST=$DB DB_PORT=5432 DB_NAME=foodrescue DB_USER=foodrescue \
  DB_PASSWORD=$DB_PASSWORD DB_SSL=disable PORT=8080 LOG_LEVEL=warn CORS_ORIGINS=http://localhost:5173 \
  nohup node src/server.js >/tmp/api.log 2>&1 &)"
for _ in $(seq 1 30); do
  node 'curl -fsS localhost:8080/health >/dev/null 2>&1' && break
  sleep 1
done
node 'curl -fsS localhost:8080/health; echo'

step "Frontend: install, lint, type check + build, unit tests"
node 'cd /tmp/w/frontend && npm ci --no-audit --no-fund --loglevel=error && npm run lint --silent && npm run build --silent 2>&1 | tail -n 4 && npx vitest run 2>&1 | tail -n 8'

step "Contract: the frontend HTTP client against the real API (fresh seed)"
py python db/dbtool.py seed --yes >/dev/null
node 'cd /tmp/w/frontend && FRN_API_URL=http://localhost:8080 npx vitest run src/api/httpApi.contract.test.ts 2>&1 | tail -n 14'

step "A5: expiry Lambda as the least-privilege expiry_lambda role"
docker exec "$DB" psql -q -U foodrescue -d foodrescue -c "ALTER ROLE expiry_lambda PASSWORD '$LAMBDA_PASSWORD'"
lambda_run() {
  docker exec -w /work/lambda/expiry -e DB_USER=expiry_lambda -e DB_PASSWORD="$LAMBDA_PASSWORD" -e DB_SSL=disable "$PY" \
    python -c 'import json, handler; print(json.dumps(handler.handler({"source": "e2e-local"}, None)))'
}
first="$(lambda_run)"; echo "$first"
echo "$first" | grep -q '"expiredListingIds": \[7\]' || { echo "A5 FAILED: listing 7 was not expired" >&2; exit 1; }
node 'curl -fsS localhost:8080/listings | grep -q "\"id\":7," && exit 1 || echo "listing 7 is not in GET /listings"'

step "A6: re-running the Lambda is harmless; every consistency check passes"
second="$(lambda_run)"; echo "$second"
echo "$second" | grep -q '"expiredCount": 0' || { echo "A6 FAILED: second run expired something" >&2; exit 1; }
py python db/dbtool.py check

step "A7: impact totals through the API (expired 11 -> 20)"
impact="$(node 'curl -fsS localhost:8080/admin/impact -H "X-Demo-User: 1"')"
echo "$impact"
for kv in '"portionsListed":72' '"portionsReserved":27' '"portionsCollected":12' \
          '"portionsNoShow":2' '"portionsExpired":20' '"portionsAvailableNow":25'; do
  echo "$impact" | grep -q "$kv" || { echo "A7 FAILED: expected $kv" >&2; exit 1; }
done
code="$(node 'curl -s -o /dev/null -w "%{http_code}" localhost:8080/admin/impact -H "X-Demo-User: 4"')"
[ "$code" = 403 ] || { echo "A7b FAILED: recipient got $code from /admin/impact" >&2; exit 1; }
echo "A7b: recipient gets 403 from /admin/impact"

step "API log check: no request bodies in the request log"
if node 'grep -q "Contract-test rice bowls" /tmp/api.log'; then echo "API log contains a request body" >&2; exit 1; fi
echo "no request bodies in the API log"

step "Demo step 4 helper: short-lived listing through the API"
out="$(node 'API=http://localhost:8080 bash /tmp/w/scripts/demo/short-lived-listing.sh 3')"
echo "$out"
new_id="$(echo "$out" | sed -n 's/^Created listing \([0-9]*\) .*/\1/p')"
[ -n "$new_id" ] || { echo "demo helper did not report a listing id" >&2; exit 1; }
node "curl -fsS localhost:8080/listings | grep -q '\"id\":$new_id,'" \
  || { echo "demo listing $new_id is not in GET /listings" >&2; exit 1; }
echo "listing $new_id is on the browse list"
if node 'API=http://localhost:8080 bash /tmp/w/scripts/demo/short-lived-listing.sh 0' 2>/dev/null; then
  echo "demo helper accepted 0 minutes" >&2; exit 1
fi
echo "demo helper rejects a bad duration"

printf '\n\033[1;32mEnd-to-end run passed.\033[0m\n'
