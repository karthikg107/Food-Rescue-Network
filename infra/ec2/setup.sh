#!/usr/bin/env bash
# Invoked as root by SSM. Arguments contain stack outputs, never passwords.
set -euo pipefail
release_dir="$1"
config_b64="$2"
cloud-init status --wait
export PATH="/usr/local/bin:$PATH"
bash "$release_dir/infra/ec2/install-node.sh"
install -d -m 755 /etc/frn /opt/frn/runtime /var/log/frn
install -d -m 700 /run/frn
id frn >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/frn frn
printf '%s' "$config_b64" | base64 --decode > /etc/frn/config.json
chmod 600 /etc/frn/config.json
python3 -m venv /opt/frn/infra-venv
/opt/frn/infra-venv/bin/pip install --disable-pip-version-check -r "$release_dir/infra/ec2/requirements.txt"
curl --fail --silent --show-error --retry 3 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o /etc/frn/global-bundle.pem
install -m 600 "$release_dir/infra/ec2/database.py" /opt/frn/runtime/database.py
/opt/frn/infra-venv/bin/python /opt/frn/runtime/database.py bootstrap "$release_dir"
install -m 644 "$release_dir/infra/ec2/frn-api.service" /etc/systemd/system/frn-api.service
install -m 644 "$release_dir/infra/ec2/frn-db-env.service" /etc/systemd/system/frn-db-env.service

# Generate nginx and CloudWatch configuration without shell interpolation of JSON.
python3 - <<'PY'
import json
from pathlib import Path
settings = json.loads(Path('/etc/frn/config.json').read_text())
origin = settings['FrontendUrl']
nginx = '''map $http_origin $frn_cors_origin {
    default "";
    "ORIGIN" $http_origin;
}
server {
    listen 80;
    server_name _;
    location = /infra-health {
        default_type application/json;
        return 200 '{"infrastructure":"ready"}';
    }
    location /api/ {
        add_header Access-Control-Allow-Origin $frn_cors_origin always;
        add_header Access-Control-Allow-Methods "GET, POST, PATCH, DELETE, OPTIONS" always;
        add_header Access-Control-Allow-Headers "Content-Type, X-Demo-User" always;
        add_header Vary "Origin" always;
        if ($request_method = OPTIONS) { return 204; }
        proxy_hide_header Access-Control-Allow-Origin;
        proxy_hide_header Access-Control-Allow-Methods;
        proxy_hide_header Access-Control-Allow-Headers;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 30s;
        proxy_pass http://127.0.0.1:8080/;
    }
    location / { return 404; }
}
'''.replace('ORIGIN', origin)
Path('/etc/nginx/conf.d/frn.conf').write_text(nginx)
# The distribution's default server would otherwise compete for port 80.
Path('/etc/nginx/nginx.conf').write_text('''user nginx;
worker_processes auto;
error_log /var/log/nginx/error.log;
pid /run/nginx.pid;
include /usr/share/nginx/modules/*.conf;
events { worker_connections 1024; }
http {
    include /etc/nginx/mime.types;
    default_type application/octet-stream;
    access_log /var/log/nginx/access.log;
    sendfile on;
    include /etc/nginx/conf.d/*.conf;
}
''')
files = ['/var/log/frn/api.log', '/var/log/nginx/access.log', '/var/log/nginx/error.log', '/var/log/cloud-init-output.log']
agent = {'agent': {'region': settings['Region']}, 'logs': {'logs_collected': {'files': {'collect_list': [
    {'file_path': file, 'log_group_name': settings['ApiLogGroup'], 'log_stream_name': '{instance_id}/' + Path(file).name}
    for file in files
]}}}}
Path('/opt/aws/amazon-cloudwatch-agent/etc/frn.json').write_text(json.dumps(agent))
PY
touch /var/log/frn/api.log
chmod 644 /var/log/frn/api.log
cat > /etc/logrotate.d/frn <<'EOF'
/var/log/frn/api.log {
    daily
    rotate 7
    compress
    missingok
    notifempty
    copytruncate
}
EOF
nginx -t
systemctl enable nginx
systemctl restart nginx
/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl -a fetch-config -m ec2 -c file:/opt/aws/amazon-cloudwatch-agent/etc/frn.json -s
systemctl daemon-reload

if [[ -f "$release_dir/backend/start.sh" ]]; then
  chown -R frn:frn "$release_dir/backend"
  if [[ -f "$release_dir/backend/install.sh" ]]; then
    # Expansion belongs to the child shell.
    # shellcheck disable=SC2016
    runuser -u frn -- bash -c 'cd "$1/backend" && bash install.sh' bash "$release_dir"
  fi
  previous_release="$(readlink -f /opt/frn/current 2>/dev/null || true)"
  ln -sfn "$release_dir" /opt/frn/current
  systemctl enable frn-api
  systemctl restart frn-api
  healthy=false
  for attempt in {1..30}; do
    if curl --fail --silent http://127.0.0.1:8080/health >/dev/null; then
      healthy=true
      break
    fi
    echo "Waiting for backend health ($attempt/30)..."
    sleep 2
  done
  if [[ "$healthy" != true ]]; then
    echo 'Backend health check failed; restoring the previous release.' >&2
    if [[ -n "$previous_release" && -f "$previous_release/backend/start.sh" ]]; then
      ln -sfn "$previous_release" /opt/frn/current
      systemctl restart frn-api
    else
      systemctl stop frn-api
    fi
    exit 1
  fi
  echo 'Backend deployment is healthy.'
else
  echo 'Infrastructure ready. backend/start.sh is absent; the API has not been deployed.'
fi
curl --fail --silent http://127.0.0.1/infra-health

# Keep recent releases plus the active target; dependency directories can be large.
python3 - <<'PY'
import shutil
from pathlib import Path
root = Path('/opt/frn/releases')
releases = sorted((p for p in root.iterdir() if p.is_dir() and not p.is_symlink()), key=lambda p: p.stat().st_mtime, reverse=True)
keep = set(releases[:5])
keep.add(Path('/opt/frn/current').resolve())
for path in releases:
    if path not in keep:
        shutil.rmtree(path)
PY
