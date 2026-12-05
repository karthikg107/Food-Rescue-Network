# Runbook: database and listing expiry on AWS

Owner: Krishna. How the database and the expiry job are set up, run, checked and
removed from a terminal, plus short talking points for the presentation (PRD §15:
"each member should be able to explain their own AWS component").

Picture of the whole system: [architecture.md](architecture.md).

## Before you start

| Need | Where it comes from |
|---|---|
| AWS CLI v2, signed in (`aws sts get-caller-identity` works) | Your laptop: `aws configure` or SSO. Never paste keys into files or chat. |
| `AWS_REGION` | The team's region |
| RDS PostgreSQL 16 instance with **IAM database authentication on** | Dereck's infra scripts (integration-notes §1) |
| Its identifier, e.g. `frn-db` | Dereck |
| The API's EC2 instance ID (to reach the private database) | Dereck / `backend/docs/DEPLOY.md` |

Put the non-secret values in `scripts/expiry/expiry.env` (copy `expiry.env.example`; the file is git-ignored):

```bash
AWS_REGION=us-east-1
DB_INSTANCE_ID=frn-db
DB_NAME=foodrescue
```

The deploy script finds the database's VPC, subnets and security group by itself.

## 1. Initialise the database (once, then after each new migration)

RDS is private, so `dbtool.py` runs **on the EC2 instance**, which has the repo's
`db/` folder under `/opt/food-rescue-api/current/` after the first backend deploy.
Open a shell there without SSH:

```bash
aws ssm start-session --target <ec2-instance-id>
```

On the instance (`sudo -i` first: the service settings file is readable only by root and the API's user):

```bash
sudo -i
cd /opt/food-rescue-api/current
set -a; . /etc/food-rescue-api/env; set +a        # DB_HOST, DB_USER, DB_SSL=verify, DB_SSL_CA ...
export DB_PASSWORD="$(aws ssm get-parameter --name /frn/db/app-password --with-decryption \
                      --query Parameter.Value --output text)"
python3 db/dbtool.py migrate      # V001 schema, V002 views, V003 expiry_lambda login
python3 db/dbtool.py seed --yes   # DESTRUCTIVE: reloads the fictional demo data
python3 db/dbtool.py check        # only stale_active_listing may fail, until the first expiry run
python3 db/dbtool.py impact       # 72 / 27 / 12 / 2 / 11 / 25
```

Alternative: `RUN_MIGRATIONS=1 backend/deploy/deploy.sh` runs `migrate` during a backend deploy.

## 2. Deploy the expiry Lambda and its schedule (from your laptop)

```bash
scripts/expiry/package.sh     # builds lambda/expiry/build/expiry.zip (handler + pg8000 + RDS CA bundle)
scripts/expiry/deploy.sh      # IAM role, security group + DB ingress rule, log group, function, EventBridge rule
```

`deploy.sh` is safe to re-run after any change. It creates:

| Resource | Name |
|---|---|
| Lambda function | `frn-listing-expiry` (Python 3.13, in the database's private subnets) |
| IAM role | `frn-expiry-lambda-role`: basic logging + VPC access + `rds-db:connect` as `expiry_lambda` only |
| Security group | `frn-expiry-lambda-sg`, allowed into the DB security group on 5432 |
| Log group | `/aws/lambda/frn-listing-expiry`, 7-day retention |
| EventBridge rule | `frn-listing-expiry-schedule`, `rate(5 minutes)` |

## 3. Operate

```bash
scripts/expiry/invoke.sh --dry-run   # what would expire, changes nothing
scripts/expiry/invoke.sh             # run it now; prints {"expiredCount":…, "expiredListingIds":[…]}
scripts/expiry/schedule.sh demo      # every minute, for the presentation
scripts/expiry/schedule.sh normal    # back to every 5 minutes
scripts/expiry/schedule.sh off       # pause
scripts/expiry/logs.sh 30m           # tail the Lambda's CloudWatch log
```

Demo listing that expires in a few minutes (works from any laptop, through the API):

```bash
API=http://<ec2-public-dns>:8080 scripts/demo/short-lived-listing.sh 3
```

## 4. Check CloudWatch (checklist A9)

Each run writes one JSON line. In the console, open **CloudWatch → Logs Insights**,
pick `/aws/lambda/frn-listing-expiry`, and run:

```
fields @timestamp, expiredCount, expiredListingIds, source
| filter event = "expiry_run"
| sort @timestamp desc
| limit 20
```

Each run is also a row in the database: `SELECT * FROM expiry_runs ORDER BY ran_at DESC LIMIT 5;`.
`request_id` matches the Lambda request ID in the log.

The API's request log is in the log group Dereck configures (e.g. `/frn/api`). It holds
method, path, status, duration and user ID, never request bodies or passwords.

## 5. Clean up (checklist A10)

```bash
scripts/expiry/teardown.sh   # rule, function, log group, IAM role, Lambda SG and its DB ingress rule
```

It removes only resources with the names above. Then run Dereck's teardown for RDS,
EC2 and S3, and the verify commands in `docs/demo-checklist.md`.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `deploy.sh`: "IAM database authentication is off" | `aws rds modify-db-instance --db-instance-identifier <id> --enable-iam-database-authentication --apply-immediately` |
| Lambda times out connecting | DB security group lacks the Lambda SG rule (re-run `deploy.sh`), or the function isn't in the DB's subnets |
| `PAM authentication failed for user "expiry_lambda"` | Migrations not applied (V003 creates the login and grants `rds_iam`), or the role policy names another DB user |
| `permission denied for table listings` | V003 grants are missing; run `dbtool.py migrate` |
| `dbtool.py` refuses: "changed after it was applied" | Someone edited an applied migration. Revert it and add `V005__…` instead |
| `check` shows `stale_active_listing` | Normal until the first expiry run; if it persists, the schedule is off (`schedule.sh normal`) |

## Talking points (about one minute)

- **Data model:** four tables (locations, users, listings, reservations) plus `expiry_runs`.
  Constraints make overselling impossible even if the API had a bug: `quantity_available`
  can never go below 0 or above what was offered.
- **Status stays right by itself:** a trigger flips ACTIVE ↔ FULLY_RESERVED from the
  available quantity. The browse view also hides listings past their deadline, so the page is
  correct even between expiry runs.
- **Expiry:** EventBridge invokes a small Python Lambda every 5 minutes. One `UPDATE` sets
  `EXPIRED` only on ACTIVE/FULLY_RESERVED listings past their deadline, so running it twice
  changes nothing (idempotent). Each run is logged to CloudWatch and recorded in `expiry_runs`.
- **Security:** the database is private. The Lambda has no password: it gets a 15-minute
  IAM token and signs in as `expiry_lambda`, which may only read listings, change their status
  and record runs. No NAT gateway, so no internet access and no extra cost.
- **Everything is a script:** `dbtool.py` for schema and seed, `scripts/expiry/*.sh` to
  deploy, run, watch and tear down. `scripts/e2e-local.sh` and the CI check the whole flow
  before anything reaches AWS.
