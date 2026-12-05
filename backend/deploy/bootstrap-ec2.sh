#!/usr/bin/env bash
# One-time setup of an EC2 instance (Amazon Linux 2023) to run the API.
# ALTERNATIVE deploy path, for a hand-built instance only. The team deploys with
# infra/ (see backend/docs/DEPLOY.md); this script refuses to run on an infra/ instance.
#
# Run as root, e.g. as EC2 user data or once through SSM Run Command:
#
#   sudo AWS_REGION=us-east-1 DB_HOST=<rds-endpoint> DB_USER=<app db user> \
#        CORS_ORIGINS=http://<frontend-bucket>.s3-website-us-east-1.amazonaws.com \
#        bash bootstrap-ec2.sh
#
# Safe to re-run. It installs Node.js (and Python + pg8000 for db/dbtool.py),
# creates the service user and directories, and writes the non-secret service
# environment. The DB password stays in SSM Parameter Store (/frn/db/app-password)
# and is read by the API at startup.
# The systemd unit is installed by the first deploy (remote-install.sh).
set -euo pipefail

: "${AWS_REGION:?set AWS_REGION}"
: "${DB_HOST:?set DB_HOST to the RDS endpoint}"
: "${DB_USER:?set DB_USER to the app DB user, not the RDS master user}"
DB_NAME="${DB_NAME:-foodrescue}"
DB_PASSWORD_SSM_PARAM="${DB_PASSWORD_SSM_PARAM:-/frn/db/app-password}"
PORT="${PORT:-8080}"
CORS_ORIGINS="${CORS_ORIGINS:-}"
NODE_MAJOR="${NODE_MAJOR:-24}"
APP_USER=foodrescue
APP_DIR=/opt/food-rescue-api
ENV_DIR=/etc/food-rescue-api
LOG_DIR=/var/log/food-rescue

log() { echo "[bootstrap] $*"; }

# The team's deploy path is infra/ (Dereck). Never mix the two on one instance.
if [[ -f /etc/frn/config.json ]]; then
  echo "This instance is managed by infra/ (found /etc/frn/config.json). Deploy with infra/, not backend/deploy/." >&2
  exit 1
fi

# --- Node.js (official binary; checksum checked against nodejs.org SHASUMS256) ---
case "$(uname -m)" in
  x86_64) NODE_ARCH=x64 ;;
  aarch64) NODE_ARCH=arm64 ;;
  *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]]; then
  log "installing Node.js ${NODE_MAJOR}.x (${NODE_ARCH})"
  tmp="$(mktemp -d)"
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  file="$(grep -oE "node-v[0-9.]+-linux-${NODE_ARCH}\.tar\.xz" "$tmp/SHASUMS256.txt" | head -1)"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "$tmp/$file" -C /usr/local/lib/nodejs
  dir="/usr/local/lib/nodejs/${file%.tar.xz}"
  for bin in node npm npx; do ln -sfn "$dir/bin/$bin" "/usr/local/bin/$bin"; done
  rm -rf "$tmp"
fi
log "node $(node -v), npm $(npm -v)"

command -v aws >/dev/null || { log "installing AWS CLI"; dnf install -y awscli; }
# db/dbtool.py runs migrations from this instance (RDS is private).
command -v pip3 >/dev/null || dnf install -y python3-pip
python3 -c 'import pg8000' 2>/dev/null || pip3 install --quiet pg8000

# --- user and directories ---
id "$APP_USER" >/dev/null 2>&1 || useradd --system --home-dir "$APP_DIR" --shell /sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR/releases" "$ENV_DIR" "$LOG_DIR"
chown "$APP_USER:$APP_USER" "$APP_DIR" "$APP_DIR/releases" "$LOG_DIR"
chmod 750 "$LOG_DIR"

# --- RDS TLS certificate bundle ---
curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o "$APP_DIR/rds-global-bundle.pem"
chmod 644 "$APP_DIR/rds-global-bundle.pem"

# --- non-secret service environment ---
cat > "$ENV_DIR/env" <<EOF
NODE_ENV=production
PORT=${PORT}
AWS_REGION=${AWS_REGION}
DB_HOST=${DB_HOST}
DB_PORT=5432
DB_NAME=${DB_NAME}
DB_USER=${DB_USER}
DB_PASSWORD_SSM_PARAM=${DB_PASSWORD_SSM_PARAM}
DB_SSL=verify
DB_SSL_CA=${APP_DIR}/rds-global-bundle.pem
CORS_ORIGINS=${CORS_ORIGINS}
LOG_LEVEL=info
EOF
chmod 640 "$ENV_DIR/env"
chown root:"$APP_USER" "$ENV_DIR/env"

# --- log rotation (the CloudWatch agent tails $LOG_DIR/api.log) ---
cat > /etc/logrotate.d/food-rescue-api <<EOF
$LOG_DIR/api.log {
  daily
  rotate 3
  maxsize 50M
  missingok
  notifempty
  compress
  copytruncate
}
EOF

log "done. Next: run deploy.sh from your machine or the pipeline."
