#!/usr/bin/env bash
# Demo step 4 (docs/demo-checklist.md): post a listing whose pickup deadline is a
# few minutes away, so the audience can watch the expiry job take it down.
#
# It goes through the public API as the demo provider, so it works from any
# laptop. (db/seeds/short_lived_listing.sql does the same directly in SQL, but on
# AWS the database is private and only reachable from the EC2 instance.)
#
# Usage:
#   API=http://<elastic-ip>/api      scripts/demo/short-lived-listing.sh        # AWS (stack output ApiBaseUrl), 3 minutes
#   API=http://localhost:8080        scripts/demo/short-lived-listing.sh 5      # deadline in 5 minutes
#
# Optional: PROVIDER_ID (default 2, North Hall Kitchen), LOCATION_ID (default 1).
set -euo pipefail

: "${API:?Set API to the backend base URL, the stack output ApiBaseUrl, e.g. API=http://<elastic-ip>/api}"
MINUTES="${1:-3}"
PROVIDER_ID="${PROVIDER_ID:-2}"
LOCATION_ID="${LOCATION_ID:-1}"

if ! [[ "$MINUTES" =~ ^[0-9]+$ ]] || (( MINUTES < 1 || MINUTES > 60 )); then
  echo "Minutes must be a whole number from 1 to 60 (got '$MINUTES')." >&2
  exit 2
fi

# GNU date (Linux, Git Bash) first, then BSD date (macOS).
deadline="$(date -u -d "+${MINUTES} minutes" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
            || date -u -v+"${MINUTES}"M +%Y-%m-%dT%H:%M:%SZ)"

body=$(cat <<EOF
{"title": "Demo: sandwich platter (expires in ${MINUTES} min)",
 "description": "Short-lived listing for the expiry demo.",
 "quantityOffered": 5,
 "locationId": ${LOCATION_ID},
 "pickupEnd": "${deadline}"}
EOF
)

response="$(curl -sS -w '\n%{http_code}' -X POST "${API%/}/listings" \
  -H 'Content-Type: application/json' -H "X-Demo-User: ${PROVIDER_ID}" -d "$body")"
status="${response##*$'\n'}"
json="${response%$'\n'*}"

if [[ "$status" != 201 ]]; then
  echo "The API refused the listing (HTTP $status): $json" >&2
  exit 1
fi

id="$(printf '%s' "$json" | sed -n 's/^{"id":\([0-9]*\).*/\1/p')"
echo "Created listing ${id:-?} with pickup deadline ${deadline} (UTC), ${MINUTES} min from now."
echo "It shows on the browse page until then. After the next expiry run, check:"
echo "  scripts/expiry/logs.sh 10m      # look for \"expiredListingIds\":[${id:-<id>}]"
