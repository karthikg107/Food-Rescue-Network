# Runbook: database and listing expiry on AWS

Owner: Krishna. How the database and the expiry job are set up, run, checked and
removed from a terminal, plus short talking points for the presentation (PRD §15:
"each member should be able to explain their own AWS component").

It builds on Dereck's stack ([`infra/README.md`](../infra/README.md)); picture of
the whole system: [architecture.md](architecture.md).

**Student sandbox:** follow [`infra/STUDENT-LAB.md`](../infra/STUDENT-LAB.md) for
the provided account. It reuses LabRole, uses SSM for the administrator password,
and uses a dedicated password for the same restricted expiry DB role. The admin
helper below supports both modes. Initial deployment and GitHub deployment remain
disabled until usage is explicitly authorized. The sandbox deletes everything at
session end; this differs from a persistent Learner Lab.

## What the infrastructure deployment already does

`bash scripts/infra/deploy.sh` (Dereck, first deployment) and the **Deploy to AWS**
workflow (every push to `main`) already:

- create RDS PostgreSQL 16 **`food-rescue-network-db`** in private subnets (IAM
  database authentication and Secrets Manager in standard mode; SSM passwords in student mode);
- apply `db/migrations` as the admin (so V003 can create the `expiry_lambda` login);
- create the API's limited role `frn_app` (password in SSM `/frn/db/app-password`);
- run `scripts/expiry/package.sh` and `scripts/expiry/deploy.sh` with the stack's
  `DatabaseInstanceId` and private subnets (the workflow later only updates the code).

Student mode uses `scripts/infra/student.py expiry` and the separate CloudFormation
expiry stack instead of the standard role-creating expiry deploy script. The
pipeline also verifies public HTTP/CORS and Lambda database connectivity.

They **never load demo data**. That, the demo-day schedule and the checks are yours.

Values you'll need, from the stack outputs
(`aws cloudformation describe-stacks --stack-name food-rescue-network --query 'Stacks[0].Outputs'`):

| Output | Used for |
|---|---|
| `ApiInstanceId` | SSM session to the instance |
| `ApiBaseUrl` | `http://<elastic-ip>/api`, the API through nginx (`API=` below) |
| `FrontendUrl` | the website |
| `DatabaseInstanceId` | `food-rescue-network-db` |

For the `scripts/expiry/*.sh` commands on your laptop, create `scripts/expiry/expiry.env`
(copy `expiry.env.example`, git-ignored) with the region and `DB_INSTANCE_ID=food-rescue-network-db`.
They need the AWS CLI signed in (`aws sts get-caller-identity` works). Never paste keys into files or chat.

## 1. Load the demo data (before the presentation)

RDS is private, so this runs **on the EC2 instance**, through Systems Manager (no SSH).
The demo reset needs the admin login: `frn_app` cannot `TRUNCATE` tables or touch
`expiry_runs`. `db/run_as_admin_on_ec2.py` fetches the admin password from Secrets
Manager (standard) or SSM SecureString (student) with the instance role and passes
it to `dbtool.py` without ever showing it.

```bash
aws ssm start-session --target <ApiInstanceId>     # needs the Session Manager plugin
```

On the instance:

```bash
H="sudo /opt/frn/infra-venv/bin/python /opt/frn/current/db/run_as_admin_on_ec2.py"
$H status        # every migration "applied"
$H seed --yes    # DESTRUCTIVE: reloads the fictional demo data, then prints the totals
$H check         # only stale_active_listing may FAIL, until the first expiry run
$H impact        # listed 72, reserved 27, collected 12, no_show 2, expired 11, available 25
```

## 2. Operate the expiry job (from your laptop)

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
API=<ApiBaseUrl> scripts/demo/short-lived-listing.sh 3
```

The resources, all created by `scripts/expiry/deploy.sh`:

| Resource | Name |
|---|---|
| Lambda function | `frn-listing-expiry` (Python 3.13, in the database's private subnets) |
| IAM role | `frn-expiry-lambda-role`: logs + VPC access + `rds-db:connect` as `expiry_lambda` only |
| Security group | `frn-expiry-lambda-sg`, allowed into the DB security group on 5432 |
| Log group | `/aws/lambda/frn-listing-expiry`, 7-day retention |
| EventBridge rule | `frn-listing-expiry-schedule`, `rate(5 minutes)` |

Dereck's stack adds a CloudWatch alarm on Lambda errors, sent to the alarm SNS topic.

## 3. Check CloudWatch (checklist A9)

Each run writes one JSON line. In the console, open **CloudWatch → Logs Insights**,
pick `/aws/lambda/frn-listing-expiry`, and run:

```
fields @timestamp, expiredCount, expiredListingIds, source
| filter event = "expiry_run"
| sort @timestamp desc
| limit 20
```

Each run is also a row in the `expiry_runs` table; its `request_id` matches the
Lambda request ID in the log.

The API and nginx logs are in `/food-rescue-network/api`; deployment output is in
`/food-rescue-network/deploy`. They hold method, path, status and timing, never
request bodies or passwords.

## 4. Clean up (checklist A10)

`bash scripts/infra/teardown.sh` (Dereck) removes everything, and calls
`scripts/expiry/teardown.sh --yes` for the expiry resources. To remove only the
expiry job, run `scripts/expiry/teardown.sh` yourself; it deletes only the names above.

In student mode, **use the infrastructure teardown**, which deletes the student
expiry stack and preserves the school's shared LabRole/LabInstanceProfile. Do not
run the standard role-deleting expiry teardown against the lab deployment.

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `seed`: `permission denied for table expiry_runs` | It ran as `frn_app`. Use `db/run_as_admin_on_ec2.py` (§1) |
| `run_as_admin_on_ec2.py`: `/etc/frn/config.json not found` | Not on the instance, or not with `sudo` |
| Lambda times out connecting | DB security group lacks the Lambda SG rule (re-run `scripts/expiry/deploy.sh`), or the function isn't in the private subnets |
| `PAM authentication failed for user "expiry_lambda"` | Migrations not applied (V003 creates the login and grants `rds_iam`) |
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
- **Database privileges:** the database is private. Standard Lambda uses an IAM
  token; student Lambda uses a generated password because the shared LabRole
  cannot be modified. Both use `expiry_lambda`, which may only read listings,
  change their status and record runs. The API uses `frn_app` (app tables only);
  only the administrator can migrate/reset data. No NAT gateway is required;
  other AWS usage charges still apply.
- **Everything is a script:** `dbtool.py` for schema and seed, `scripts/expiry/*.sh` to
  deploy, run, watch and tear down. `scripts/e2e-local.sh` and the CI check the whole flow
  before anything reaches AWS.
