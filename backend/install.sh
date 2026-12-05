#!/usr/bin/env bash
# Infrastructure deployment hook; invoked as the unprivileged frn user.
set -euo pipefail
cd "$(dirname "$0")"
npm ci --omit=dev --no-audit --no-fund
