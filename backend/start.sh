#!/usr/bin/env bash
# Keep Node in the foreground so systemd can supervise and stop it.
set -euo pipefail
cd "$(dirname "$0")"
exec node src/server.js
