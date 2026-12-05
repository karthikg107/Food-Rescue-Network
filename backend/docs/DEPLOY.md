# Deploying the API to EC2

The API runs as a systemd service on port 8080, on a small Amazon Linux 2023
instance. Deploys go through S3 and SSM Run Command, so they don't need SSH
(PRD section 13: remove SSH after setup). The same script works from a laptop
and from the pipeline.

```
deploy.sh (laptop/CI)                       EC2 instance (SSM agent, as root)
  git archive backend/ db/  ──► S3 artifacts bucket
  aws ssm send-command ───────────────────►  download artifact
                                             remote-install.sh:
                                               releases/<version>/  npm ci --omit=dev
                                               [python3 db/dbtool.py migrate if RUN_MIGRATIONS=1]
                                               current -> releases/<version>
                                               systemctl restart food-rescue-api
                                               GET /health  (rolls back if it fails)
```

## What infrastructure needs to provide (Dereck)

| Resource | Requirement |
|---|---|
| EC2 instance | Amazon Linux 2023, tags `Project=food-rescue-network`, `Role=api` (or pass `INSTANCE_IDS`). SSM agent (preinstalled on AL2023). |
| Instance profile | `AmazonSSMManagedInstanceCore`; `s3:GetObject` on `arn:aws:s3:::<artifacts-bucket>/backend/*`; `ssm:GetParameter` on `arn:aws:ssm:<region>:<acct>:parameter/frn/db/app-password`; `kms:Decrypt` for that SecureString (the default `aws/ssm` key needs no extra grant); `sns:Publish` on the reservation topic, if SNS is used. |
| Database | RDS PostgreSQL 16 (integration-notes section 1). The API uses **its own DB user**, not the RDS master user; its password is the SecureString `/frn/db/app-password`. That user needs `SELECT, INSERT, UPDATE` on `locations`, `users`, `listings`, `reservations`, `SELECT` on the views, and `USAGE` on the identity sequences. If it also runs migrations, it needs to own the schema objects. |
| Security groups | API SG: inbound TCP **8080** from where the demo runs (no SSH after setup). RDS SG: inbound 5432 **only from the API SG** (and the Lambda SG, which Krishna's script adds). |
| Outbound internet from EC2 | Needed for `npm ci` (npm registry), the Node/pg8000 installs, and the SSM/S3 endpoints. A public subnet with a public IP avoids a NAT Gateway (PRD cost note). |
| Artifacts bucket | Private S3 bucket, e.g. `frn-artifacts-<account-id>`; a lifecycle rule expiring `backend/releases/` after ~14 days keeps it small. |
| CloudWatch agent | Tail `/var/log/food-rescue/api.log` (one JSON object per line) into a log group such as `/frn/api`, with short retention (e.g. 7 days). |
| Deployer identity (CLI user/CI role) | `s3:PutObject` on `<artifacts-bucket>/backend/*`; `ec2:DescribeInstances`; `ssm:SendCommand` on the `AWS-RunShellScript` document and on instances tagged `Project=food-rescue-network`; `ssm:GetCommandInvocation`. |
| Frontend | Build with `VITE_API_BASE_URL=http://<ec2-public-dns>:8080`, and put the S3 website origin in `CORS_ORIGINS`. |

## First-time instance setup

Run `deploy/bootstrap-ec2.sh` as root once, either as EC2 user data or via SSM:

```bash
sudo AWS_REGION=us-east-1 DB_HOST=<rds-endpoint> DB_USER=<api db user> \
     CORS_ORIGINS=http://<frontend-bucket>.s3-website-us-east-1.amazonaws.com \
     bash bootstrap-ec2.sh
```

Optional: `DB_NAME` (default `foodrescue`), `DB_PASSWORD_SSM_PARAM` (default
`/frn/db/app-password`), `PORT` (default 8080).

The script installs:

- Node.js 24 (checksum checked)
- Python `pg8000`, for `db/dbtool.py`
- the `foodrescue` service user, `/opt/food-rescue-api` and `/var/log/food-rescue`
- the RDS CA bundle, so the API uses `DB_SSL=verify`
- the non-secret service environment `/etc/food-rescue-api/env`

## Deploy

```bash
export AWS_REGION=us-east-1 ARTIFACT_BUCKET=frn-artifacts-<account-id>
backend/deploy/deploy.sh                                  # test, package, upload, install, health-check
RUN_MIGRATIONS=1 backend/deploy/deploy.sh                 # first deploy, or after a new db/migrations file
API_URL=http://<ec2-public-dns>:8080 backend/deploy/deploy.sh   # also check /health from outside
```

Only **committed** files are deployed (`git archive HEAD`), so a stray `.env`
can't ship. `RUN_MIGRATIONS=1` runs `python3 db/dbtool.py migrate` on the
instance, because RDS is private. The script fetches the password from SSM only
for that command. Seeding isn't part of deploy. To load or reset demo data
(**wipes all rows**), see `db/README.md` "On AWS"; `dbtool.py` is already on the
instance under `/opt/food-rescue-api/current/db/`.

### From a pipeline

In GitHub Actions on push to `main`: configure AWS credentials through OIDC (no
long-lived keys), set up Node 24, then run `backend/deploy/deploy.sh` with
`ARTIFACT_BUCKET` and `AWS_REGION` as repository variables. In CodeBuild, use
the same command in `buildspec.yml`. The script exits non-zero when tests, the
deploy or the health check fail, so the pipeline shows the failure.

## Operate

```bash
curl http://<ec2-public-dns>:8080/health

# Service status / recent logs on the instance (via SSM)
aws ssm send-command --document-name AWS-RunShellScript --instance-ids i-0123... \
  --parameters commands='["systemctl status food-rescue-api --no-pager","tail -n 50 /var/log/food-rescue/api.log"]'

# CloudWatch Logs (after the agent is set up)
aws logs tail /frn/api --follow --since 15m
aws logs filter-log-events --log-group-name /frn/api --filter-pattern '{ $.level = "error" }'

# Roll back by redeploying an earlier commit
git checkout <older-sha> && backend/deploy/deploy.sh && git checkout main
```

## Clean up

Teardown belongs to Dereck's cleanup runbook. The API itself leaves only the
artifacts under `s3://<artifacts-bucket>/backend/`:

```bash
aws s3 rm "s3://$ARTIFACT_BUCKET/backend/" --recursive
```
