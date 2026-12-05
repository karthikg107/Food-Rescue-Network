# Acceptance checklist and demo walkthrough

Owner: Krishna. Run the whole list as a team before the presentation (PRD §15, shared responsibilities).
API examples assume `API=<ApiBaseUrl>` (the stack output, `http://<elastic-ip>/api`; locally `http://localhost:8080`) and the demo auth header `X-Demo-User` (see integration-notes §3).
AWS setup and operation of the database and expiry job: [database-and-expiry-runbook.md](database-and-expiry-runbook.md).

**Before running it on AWS, run it locally:** `scripts/e2e-local.sh` (needs only Docker) automates
§0 and A1–A7 against Postgres 16, the real API, the frontend's HTTP client and the expiry Lambda handler.
A8–A10 need AWS and are manual.

## Demo accounts (all fictional)

| id | user | role |
|---|---|---|
| 1 | admin@example.org | ADMIN |
| 2 | north.kitchen@example.org | PROVIDER, North Hall Dining |
| 3 | riverside.staff@example.org | PROVIDER, Riverside Cafe |
| 4 | alex@example.org | RECIPIENT |
| 5 | sam@example.org | RECIPIENT |
| 6 | pantry@example.org | RECIPIENT (community partner) |

## 0. Reset to a known state

Locally, run these from the repo. **On AWS the database is private:** run them on the EC2
instance through an SSM session with `db/run_as_admin_on_ec2.py` in place of `python db/dbtool.py`, as in [the runbook](database-and-expiry-runbook.md) §1.

```bash
python db/dbtool.py migrate
python db/dbtool.py seed --yes
python db/dbtool.py impact
```

Expected right after seeding:

| metric | value | from |
|---|---|---|
| portions_listed | **72** | listings 1,2,3,4,5,7 (6 is cancelled) |
| portions_reserved | **27** | reservations 1,3,4,5,6,7,8,9 (2 is cancelled) |
| portions_collected | **12** | reservations 6,7,9 |
| portions_no_show | **2** | reservation 8 |
| portions_expired | **11** | listing 5 |
| portions_available_now | **25** | listing 1 (17) + listing 2 (8) |
| listings ACTIVE / FULLY_RESERVED / EXPIRED / CANCELLED / COMPLETED | 3 / 1 / 1 / 1 / 1 | listing 7 counts as ACTIVE until the Lambda runs |

`python db/dbtool.py check`: every check passes **except** `stale_active_listing` (listing 7) until the expiry job has run once. That failure is intended, so the demo has something to expire.

## 1. Acceptance checks (PRD §14)

| # | Check | How | Expected | ✓ |
|---|---|---|---|---|
| A1 | Provider publishes, listing appears in browse | `POST /listings` as user 2, then `GET /listings` | 201; new listing in list | ☐ |
| A2 | Reserve updates availability immediately | `POST /listings/1/reservations {"quantity":2}` as user 5 | 201; `listing.quantityAvailable` 17 → 15 | ☐ |
| A3 | Over-reservation rejected | same, `{"quantity":99}` | 409 `INSUFFICIENT_QUANTITY`; availability unchanged | ☐ |
| A3b | Concurrency: no oversell | 10 parallel requests for listing 2 with 1 portion each (8 left) | exactly 8 × 201, 2 × 409, available = 0, status `FULLY_RESERVED` | ☐ |
| A4 | Cancel restores availability | `DELETE /reservations/{id from A2}` as user 5 | 200/204; available back to 17 | ☐ |
| A4b | Cancel blocked where not allowed | `DELETE /reservations/4` (listing 3 disallows) as user 4 | 409 `CANCELLATION_NOT_ALLOWED` | ☐ |
| A5 | Lambda expires past-deadline listing | `scripts/expiry/invoke.sh` | `expiredListingIds` includes 7; listing 7 not in `GET /listings` | ☐ |
| A6 | Re-run is harmless | `scripts/expiry/invoke.sh` again, then `python db/dbtool.py check` | `expiredCount: 0`; all checks PASS | ☐ |
| A7 | Impact totals match seed | fresh seed, `scripts/expiry/invoke.sh`, then `GET /admin/impact` as user 1 | listed 72, reserved 27, collected 12, no_show 2, **expired 20**, available 25 | ☐ |
| A7b | Admin endpoint protected | `GET /admin/impact` as user 4 | 403 | ☐ |
| A8 | Push triggers pipeline deploy | push a one-line UI change to `main` | pipeline/build log shows success; change is live | ☐ |
| A9 | Logs in CloudWatch | `scripts/expiry/logs.sh 1h`; API log group in console/CLI | `expiry_run` JSON lines; API request/error lines, no passwords/tokens | ☐ |
| A10 | Cleanup removes billable resources | `bash scripts/infra/teardown.sh` (handles standard/student expiry safely); then the verify commands below | nothing tagged `Project=food-rescue-network` remains | ☐ |

A3b example (bash):
```bash
for i in $(seq 1 10); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "$API/listings/2/reservations" \
    -H 'Content-Type: application/json' -H "X-Demo-User: $(( (i % 3) + 4 ))" -d '{"quantity":1}' &
done; wait
```

Cleanup verification:
```bash
aws resourcegroupstaggingapi get-resources --tag-filters Key=Project,Values=food-rescue-network \
  --query 'ResourceTagMappingList[].ResourceARN'
aws lambda get-function --function-name frn-listing-expiry      # expect ResourceNotFoundException
aws events describe-rule --name frn-listing-expiry-schedule      # expect ResourceNotFoundException
```

## 2. Live demo walkthrough (3–5 min, PRD §17)

**T−10 min**
1. `python db/dbtool.py seed --yes` (fresh relative times; on AWS: `run_as_admin_on_ec2.py seed --yes` on the EC2 instance, runbook §1)
2. `scripts/expiry/schedule.sh demo` (Lambda every minute)
3. Open the browse page, the provider dashboard (user 2) and the impact page in tabs; open a terminal on the repo.

**On stage**
| step | presenter does | audience sees |
|---|---|---|
| 1 | Browse page: point at "Veggie wraps", pickup deadline, 17 left | active listing + deadline |
| 2 | As Sam, reserve 2 | confirmation; 17 → 15 |
| 3 | Try 99 | clear error, still 15 |
| 4 | `API=<ApiBaseUrl> scripts/demo/short-lived-listing.sh 3` (prints the new id), show it in browse; talk about step 5 meanwhile; after ~3–4 min refresh: gone. Then `scripts/expiry/logs.sh 10m` | listing disappears; log line `"expiredListingIds":[<that id>]` |
| 5 | Push a small UI text change; show the pipeline run | automated build/deploy log, change live |
| 6 | Architecture slide ([architecture.md](architecture.md)): S3 (frontend), EC2 (API), RDS (data), Lambda + EventBridge (expiry), IAM (roles, IAM DB auth), CloudWatch (logs) | |

**Backup if the schedule is slow:** `scripts/expiry/invoke.sh` runs it at once.

**After the demo:** `scripts/expiry/schedule.sh normal` (or `off`), then the cleanup procedure if we're done.
