# Deploying the API to AWS

**The team's deploy path is Dereck's infrastructure in [`infra/`](../../infra/README.md).**
It creates the whole stack with CloudFormation and deploys the API on every push
to `main` (`.github/workflows/deploy.yml`). This page explains how the API runs
there, and what to check when something goes wrong.

The standalone scripts in `backend/deploy/` are an **alternative** for a
hand-built instance. Don't use them on the `infra/` stack: they install a second
service and use different paths. See [the end of this page](#alternative-standalone-scripts-backenddeploy).

## How the API runs on the `infra/` stack

```
browser ──HTTP──► EC2 nginx :80 ── /api/* (prefix removed) ──► Node API on 127.0.0.1:8080 ──► RDS (private)
```

| What | Where |
|---|---|
| Public base URL | Stack output `ApiBaseUrl`, i.e. `http://<ec2-public-dns>/api`. Health check: `<ApiBaseUrl>/health`. The frontend is built with `VITE_API_BASE_URL=<ApiBaseUrl>`. Port 8080 is not open to the internet. |
| Deploy | Push to `main`, then GitHub Actions `deploy.yml` runs `scripts/infra/release.py`: source archive to S3, then SSM Run Command, then `infra/ec2/setup.sh`. By hand: `bash scripts/infra/deploy.sh`, which deploys the whole stack, including the API. No SSH. |
| Install and start | `setup.sh` calls `backend/install.sh` (`npm ci --omit=dev`, as user `frn`), then systemd `frn-api.service` runs `backend/start.sh` (`exec node src/server.js`). |
| Health check and rollback | `setup.sh` waits for `http://127.0.0.1:8080/health` (which also checks the database). If it doesn't come up healthy, the previous release is restored and the pipeline fails. |
| Database migrations | Run on every deploy by `infra/ec2/database.py bootstrap` (`db/dbtool.py migrate` as the RDS admin). Deploys never seed demo data. |
| Configuration | A root-only loader (`frn-db-env.service`) writes `/run/frn/api.env`: the `DB_*` variables with `DB_USER=frn_app`, `DB_SSL=verify` and `DB_SSL_CA`, plus `HOST=127.0.0.1`, `PORT=8080`, `CORS_ORIGINS=<FrontendUrl>`, `AWS_REGION` and `NODE_ENV=production`. These are the same names `src/config.js` reads; no code change was needed. |
| Database login | `frn_app`, password in SSM `/frn/db/app-password`. It can read and write the four tables and read the two views, but it **can't** migrate, `TRUNCATE` or seed. That needs `frn_admin`, whose password is in Secrets Manager (standard) or SSM SecureString (student). |
| CORS | nginx answers preflight requests and sets the CORS headers for the exact frontend origin. The API's own CORS check uses the same origin. |
| Logs | `/var/log/frn/api.log` (one JSON line per request), shipped to CloudWatch log group `/food-rescue-network/api` with 7-day retention. |
| Releases | `/opt/frn/releases/<digest>.*`, with `/opt/frn/current` pointing at the live one; the five newest are kept. |

**SNS notifications are off on this stack.** `frn-api.service` blocks the
instance metadata service, so the API has no AWS credentials and
`SNS_TOPIC_ARN` isn't set. Reservations still work; the API logs
`notification_skipped`. Turning SNS on would need an infra change, so ask
Dereck first.

### Operate

```bash
API=http://<ec2-public-dns>/api            # stack output ApiBaseUrl
curl "$API/health"

# Shell on the instance without SSH (needs the Session Manager plugin)
aws ssm start-session --target <ApiInstanceId>
sudo systemctl status frn-api --no-pager
sudo tail -n 50 /var/log/frn/api.log

# CloudWatch
aws logs tail /food-rescue-network/api --follow --since 15m
aws logs filter-log-events --log-group-name /food-rescue-network/api --filter-pattern '{ $.level = "error" }'
```

Roll back by reverting the commit on `main`, which deploys the previous code.
Migrations aren't rolled back, so new migrations must also work with the
previous release of the API.

## Alternative: standalone scripts (`backend/deploy/`)

Use these only on an instance you set up by hand, **not** on the `infra/` stack.
`bootstrap-ec2.sh` and `remote-install.sh` refuse to run on an `infra/` instance
(one with `/etc/frn/config.json`).

They install the service `food-rescue-api` under `/opt/food-rescue-api`, listen
directly on port 8080, and take their settings from `/etc/food-rescue-api/env`.

```bash
# Once, as root on the instance (EC2 user data or SSM)
sudo AWS_REGION=us-east-1 DB_HOST=<rds-endpoint> DB_USER=<app db user> \
     CORS_ORIGINS=http://<frontend-site> bash backend/deploy/bootstrap-ec2.sh

# Each deploy, from your machine: test, package committed files, upload, install via SSM, health check
export AWS_REGION=us-east-1 ARTIFACT_BUCKET=<private artifacts bucket>
backend/deploy/deploy.sh
RUN_MIGRATIONS=1 backend/deploy/deploy.sh      # also runs db/dbtool.py migrate on the instance
```

The scripts need:
- **On the instance:** tags `Project=food-rescue-network` and `Role=api`, or set `INSTANCE_IDS`.
- **Instance profile:** `AmazonSSMManagedInstanceCore`, `s3:GetObject` on `<bucket>/backend/*`, and `ssm:GetParameter` on `/frn/db/app-password`.
- **Security group:** inbound TCP 8080.
- **Deployer:** `s3:PutObject`, `ec2:DescribeInstances`, `ssm:SendCommand` and `ssm:GetCommandInvocation`.
