#!/usr/bin/env bash
# ALTERNATIVE deploy path (see backend/docs/DEPLOY.md); refuses to run on an infra/ instance.
# Runs ON the EC2 instance (as root, via SSM Run Command, started by deploy.sh).
# Installs a release artifact, switches the "current" symlink, restarts the
# service and health-checks it. If the health check fails, it rolls back to the
# previous release.
#
#   remote-install.sh <artifact.tgz> <version>
#   RUN_MIGRATIONS=1 remote-install.sh ...   # also run `db/dbtool.py migrate` first
set -euo pipefail

ARTIFACT="$1"
VERSION="$2"
APP_USER=foodrescue
APP_DIR=/opt/food-rescue-api
SERVICE=food-rescue-api
KEEP_RELEASES=5
[[ "$VERSION" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad version string" >&2; exit 1; }

log() { echo "[remote-install] $*"; }
# The team's deploy path is infra/ (Dereck). Never mix the two on one instance.
if [[ -f /etc/frn/config.json ]]; then
  echo "This instance is managed by infra/ (found /etc/frn/config.json). Deploy with infra/, not backend/deploy/." >&2
  exit 1
fi
[[ -f /etc/food-rescue-api/env ]] || { echo "instance not bootstrapped; run bootstrap-ec2.sh first" >&2; exit 1; }
PORT="$(grep -E '^PORT=' /etc/food-rescue-api/env | cut -d= -f2)"; PORT="${PORT:-8080}"

REL="$APP_DIR/releases/$VERSION"
log "installing $VERSION into $REL"
rm -rf "$REL"
mkdir -p "$REL"
tar -xzf "$ARTIFACT" -C "$REL"
echo "APP_VERSION=$VERSION" > "$REL/release.env"
chown -R "$APP_USER:$APP_USER" "$REL"

log "installing production dependencies"
( cd "$REL/backend" && sudo -u "$APP_USER" env HOME="$APP_DIR" npm_config_cache="$APP_DIR/.npm" \
    npm ci --omit=dev --no-audit --no-fund --loglevel=error )

if [[ "${RUN_MIGRATIONS:-0}" == "1" ]]; then
  log "applying database migrations (db/dbtool.py migrate)"
  ( cd "$REL" && sudo -u "$APP_USER" bash -c '
      set -euo pipefail
      set -a; . /etc/food-rescue-api/env; set +a
      DB_PASSWORD="$(aws ssm get-parameter --name "$DB_PASSWORD_SSM_PARAM" --with-decryption \
                     --query Parameter.Value --output text)"
      export DB_PASSWORD
      python3 db/dbtool.py migrate' )
fi

# Keep the unit file in step with the repository.
install -m 644 "$REL/backend/deploy/food-rescue-api.service" "/etc/systemd/system/$SERVICE.service"
systemctl daemon-reload
systemctl enable "$SERVICE" >/dev/null 2>&1

PREV="$(readlink -f "$APP_DIR/current" 2>/dev/null || true)"
ln -sfn "$REL" "$APP_DIR/current.new" && mv -Tf "$APP_DIR/current.new" "$APP_DIR/current"
systemctl restart "$SERVICE"

healthy() {
  for _ in $(seq 1 20); do
    if curl -fsS -m 3 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then return 0; fi
    sleep 1.5
  done
  return 1
}

if healthy; then
  log "healthy: $(curl -fsS -m 3 "http://127.0.0.1:${PORT}/health")"
else
  log "HEALTH CHECK FAILED for $VERSION. Last log lines:"
  tail -n 30 /var/log/food-rescue/api.log || true
  if [[ -n "$PREV" && -d "$PREV" && "$PREV" != "$REL" ]]; then
    log "rolling back to $(basename "$PREV")"
    ln -sfn "$PREV" "$APP_DIR/current.new" && mv -Tf "$APP_DIR/current.new" "$APP_DIR/current"
    systemctl restart "$SERVICE"
    healthy && log "rollback healthy" || log "rollback ALSO unhealthy"
  fi
  exit 1
fi

# Prune old releases, never the current one.
CUR="$(readlink -f "$APP_DIR/current")"
ls -1dt "$APP_DIR"/releases/*/ 2>/dev/null | sed 's:/$::' | tail -n +$((KEEP_RELEASES + 1)) | while read -r old; do
  if [[ "$old" != "$CUR" ]]; then rm -rf "$old"; fi
done
log "deployed $VERSION"
