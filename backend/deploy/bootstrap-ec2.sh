#!/usr/bin/env bash
# One-time setup of an EC2 instance (Amazon Linux 2023) to run the API.
# Run as root, e.g. as EC2 user data or once through SSM Run Command:
#
#   sudo AWS_REGION=us-east-1 SSM_PARAMETER_PREFIX=/food-rescue/demo/api/ \
#        CORS_ORIGINS=http://<frontend-bucket>.s3-website-us-east-1.amazonaws.com \
#        bash bootstrap-ec2.sh
#
# Safe to re-run. It installs Node.js, creates the service user and directories,
# and writes the non-secret service environment. Secrets (DATABASE_URL) stay in
# SSM Parameter Store and are read by the API at startup.
# The systemd unit is installed by the first deploy (remote-install.sh).
set -euo pipefail

: "${AWS_REGION:?set AWS_REGION}"
: "${SSM_PARAMETER_PREFIX:?set SSM_PARAMETER_PREFIX, e.g. /food-rescue/demo/api/}"
PORT="${PORT:-80}"
CORS_ORIGINS="${CORS_ORIGINS:-}"
NODE_MAJOR="${NODE_MAJOR:-24}"
APP_USER=foodrescue
APP_DIR=/opt/food-rescue-api
ENV_DIR=/etc/food-rescue-api
LOG_DIR=/var/log/food-rescue

log() { echo "[bootstrap] $*"; }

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
SSM_PARAMETER_PREFIX=${SSM_PARAMETER_PREFIX}
DB_SSL=true
DB_SSL_CA_PATH=${APP_DIR}/rds-global-bundle.pem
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
