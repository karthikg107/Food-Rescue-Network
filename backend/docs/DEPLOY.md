# Deploying the API to EC2

The API runs as a systemd service on a small Amazon Linux 2023 instance. Deploys
go through S3 and SSM Run Command, so they don't need SSH (PRD section 13: remove
SSH after setup). The same script works from a laptop and from a pipeline
(GitHub Actions or CodeBuild).

```
deploy.sh (laptop/CI)                       EC2 instance (SSM agent, as root)
  git archive backend/ db/  ──► S3 artifacts bucket
  aws ssm send-command ───────────────────►  download artifact
                                             remote-install.sh:
                                               releases/<version>/  npm ci --omit=dev
                                               [migrations if RUN_MIGRATIONS=1]
                                               current -> releases/<version>
                                               systemctl restart food-rescue-api
                                               GET /health  (rolls back if it fails)
```

## What infrastructure needs to provide (Dereck)

| Resource | Requirement |
|---|---|
| EC2 instance | Amazon Linux 2023, tags `Project=food-rescue-network`, `Role=api` (or pass `INSTANCE_IDS`). SSM agent (preinstalled on AL2023). |
| Instance profile | `AmazonSSMManagedInstanceCore`; `s3:GetObject` on `arn:aws:s3:::<artifacts-bucket>/backend/*`; `ssm:GetParametersByPath` on `arn:aws:ssm:<region>:<acct>:parameter/food-rescue/<env>/api` (and `/food-rescue/<env>/api/*`); `kms:Decrypt` on the key for SecureStrings (default `aws/ssm` key works without an extra grant); `sns:Publish` on the reservation topic, if SNS is used. |
| Parameter Store | `/food-rescue/<env>/api/DATABASE_URL` as a **SecureString**, `postgres://<user>:<password>@<rds-endpoint>:5432/<db>`. Other env vars can live here too (e.g. `SNS_TOPIC_ARN`, `IMAGE_BASE_URL`). |
| Security groups | API SG: inbound TCP 80 from where the demo runs (no SSH after setup). RDS SG: inbound 5432 **only from the API SG**. |
| Outbound internet from EC2 | Needed for `npm ci` (npm registry), the Node install, and the SSM/S3 endpoints. A public subnet with a public IP avoids a NAT Gateway (PRD cost note). |
| Artifacts bucket | Private S3 bucket, e.g. `food-rescue-artifacts-<account-id>`; a lifecycle rule expiring `backend/releases/` after ~14 days keeps it small. |
| CloudWatch agent | Tail `/var/log/food-rescue/api.log` (one JSON object per line) into a log group like `/food-rescue/api`, with short retention (e.g. 7 days). |
| Deployer identity (CLI user/CI role) | `s3:PutObject` on `<artifacts-bucket>/backend/*`; `ec2:DescribeInstances`; `ssm:SendCommand` on the `AWS-RunShellScript` document and on instances tagged `Project=food-rescue-network`; `ssm:GetCommandInvocation`. |

## First-time instance setup

Run `deploy/bootstrap-ec2.sh` as root once, either as EC2 user data or via SSM:

```bash
aws ssm send-command --document-name AWS-RunShellScript --instance-ids i-0123... \
  --parameters commands='["curl -fsSL <url-or-s3-cp-of-bootstrap-ec2.sh> -o /tmp/b.sh","AWS_REGION=us-east-1 SSM_PARAMETER_PREFIX=/food-rescue/demo/api/ CORS_ORIGINS=http://<site> bash /tmp/b.sh"]'
```

It installs Node.js 24 (checksum checked) and creates the `foodrescue` service
user, `/opt/food-rescue-api`, `/var/log/food-rescue` and the non-secret service
environment `/etc/food-rescue-api/env`. It also downloads the RDS CA bundle, so
the API connects to RDS with verified TLS.

## Deploy

```bash
export AWS_REGION=us-east-1 ARTIFACT_BUCKET=food-rescue-artifacts-<account-id>
backend/deploy/deploy.sh                       # test, package, upload, install, health-check
RUN_MIGRATIONS=1 backend/deploy/deploy.sh      # first deploy, or after a new migration
API_URL=http://<ec2-public-dns> backend/deploy/deploy.sh   # also check /health from outside
```

Only **committed** files are deployed (`git archive HEAD`), so a stray `.env`
can't ship. `RUN_MIGRATIONS=1` applies new `db/migrations/*.sql` from the
instance, which can reach the private RDS. Seeding is deliberately not part of
deploy. To load or reset demo data on RDS (this wipes all rows), run it through SSM:

```bash
aws ssm send-command --document-name AWS-RunShellScript --instance-ids i-0123... --parameters \
  commands='["cd /opt/food-rescue-api/current/backend && sudo -u foodrescue bash -c \"set -a; . /etc/food-rescue-api/env; set +a; node scripts/migrate.js --seed\""]'
```

### From a pipeline

In GitHub Actions on push to `main`: configure AWS credentials through OIDC (no
long-lived keys), set up Node 24, then run `backend/deploy/deploy.sh` with
`ARTIFACT_BUCKET` and `AWS_REGION` as repository variables. In CodeBuild, use the
same command in `buildspec.yml`. The script exits non-zero when tests, the deploy
or the health check fail, so the pipeline shows the failure.

## Operate

```bash
# Health
curl http://<ec2-public-dns>/health

# Service status / recent logs on the instance (via SSM)
aws ssm send-command --document-name AWS-RunShellScript --instance-ids i-0123... \
  --parameters commands='["systemctl status food-rescue-api --no-pager","tail -n 50 /var/log/food-rescue/api.log"]'

# CloudWatch Logs (after the agent is set up)
aws logs tail /food-rescue/api --follow --since 15m
aws logs filter-log-events --log-group-name /food-rescue/api --filter-pattern '{ $.level = "error" }'

# Roll back by redeploying an earlier commit
git checkout <older-sha> && backend/deploy/deploy.sh && git checkout main
```

## Clean up

Teardown is in Dereck's cleanup runbook. The API leaves only the artifacts under
`s3://<artifacts-bucket>/backend/` and the Parameter Store entries under
`/food-rescue/<env>/api/`:

```bash
aws s3 rm "s3://$ARTIFACT_BUCKET/backend/" --recursive
aws ssm delete-parameters --names $(aws ssm get-parameters-by-path --path /food-rescue/demo/api/ --query 'Parameters[].Name' --output text)
```
