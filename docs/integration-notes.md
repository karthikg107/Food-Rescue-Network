# Integration notes: database ↔ API ↔ frontend

Owner: Krishna. Status: **proposal for team agreement** (PRD milestone 1, "Agree on contracts").
Anything marked **DECIDE** needs a yes from the named owner before we build on it.

## 1. Decisions taken so far

| Topic | Choice | Why |
|---|---|---|
| SQL engine | PostgreSQL 16 on RDS (single-AZ, small instance) | `RETURNING`, partial indexes, arrays, triggers; free-tier eligible class available |
| Migrations | Plain SQL in `db/migrations/V###__name.sql`, applied by `db/dbtool.py migrate` | No framework lock-in; the backend can be any language |
| IDs | `BIGINT` identity | Simple, readable in the demo |
| Time | `TIMESTAMPTZ`, stored UTC; API sends ISO-8601 with `Z`; the frontend shows local time | PRD §12 |
| Expiry Lambda | Python 3.13 + `pg8000`, signs in with **RDS IAM auth** as DB user `expiry_lambda` | No password stored; works in the VPC without a NAT gateway |
| ACTIVE ↔ FULLY_RESERVED | Set automatically by a DB trigger from `quantity_available` | The API cannot forget it |
| Migration runners | `db/dbtool.py` and `backend/scripts/migrate.js` share one `schema_migrations` table (version, checksum, advisory lock) | Either can migrate RDS; both refuse an edited migration |
| Demo sign-in | `Authorization: Bearer <token>`, one public token per seeded account; only the SHA-256 is stored (`users.token_hash`, V004) | Built by Karthik in PR #3; Cognito replaces only `backend/src/auth.js`. Replaces the `X-Demo-User` proposal |
| Wire format | snake_case JSON wrapped in `{ "data": … }`, as in [`backend/docs/API.md`](../backend/docs/API.md) | Built in PR #3. The frontend keeps camelCase types; `frontend/src/api/httpApi.ts` is the only place that maps between them |
| Verified end to end | `scripts/e2e-local.sh` (Docker only) runs DB → API → frontend client → Lambda through checks A1–A7 | Run it before merging any contract change |

**DECIDE (Dereck):** create RDS with `--enable-iam-database-authentication` and `--engine postgres`. The DB security group must accept 5432 from the backend EC2 SG; `scripts/expiry/deploy.sh` adds the rule for the Lambda SG itself.

**DECIDE (Karthik):** backend DB env var names. Proposal, same as `dbtool.py`:
`DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, DB_SSL`. The backend should use its own DB user (not the RDS master user) with the password from SSM Parameter Store `/frn/db/app-password` (SecureString).

## 2. Status rules

Listing: `ACTIVE`, `FULLY_RESERVED`, `EXPIRED`, `CANCELLED`, `COMPLETED`

```
ACTIVE ⇄ FULLY_RESERVED     automatic (trigger) when quantity_available hits / leaves 0
ACTIVE | FULLY_RESERVED → EXPIRED     expiry Lambda, once pickup_end <= now()
ACTIVE | FULLY_RESERVED → CANCELLED   provider/admin
ACTIVE | FULLY_RESERVED → COMPLETED   provider/admin (handoff done)
EXPIRED, CANCELLED, COMPLETED are final.
```

Reservation: `RESERVED → CANCELLED` (recipient, before deadline, if `allow_cancellation`),
`RESERVED → COLLECTED | NO_SHOW` (provider/admin).

Browse view (`GET /listings`) = `v_active_listings`: ACTIVE, `quantity_available > 0`, `pickup_end > now()`.
The view also hides listings that are past deadline but not yet expired, so the browse page is right even between Lambda runs.

## 3. API contract

> **Status (integration branch):** the API in PR #3 implements this contract with
> snake_case field names inside `{ "data": … }`, e.g. `quantity_available`,
> `pickup_end`, `allow_cancellation`, nested `location` / `provider`. The examples
> below show the UI's camelCase view after `httpApi.ts` maps it. The wire reference
> is [`backend/docs/API.md`](../backend/docs/API.md).

JSON (UI view) uses camelCase. Timestamps are UTC ISO-8601, e.g. `"2026-12-05T18:30:00Z"`.

### Listing
```json
{
  "id": 1, "providerId": 2, "locationId": 1, "locationName": "North Hall Dining",
  "title": "Veggie wraps", "description": "…",
  "quantityOffered": 20, "quantityAvailable": 17,
  "pickupStart": "2026-12-05T17:30:00Z", "pickupEnd": "2026-12-05T21:00:00Z",
  "imageUrl": null, "allowCancellation": true, "status": "ACTIVE",
  "createdAt": "…", "updatedAt": "…"
}
```
`imageUrl` is built by the API from `image_key` (S3). The DB stores keys, never full URLs.

### Reservation
```json
{ "id": 10, "listingId": 1, "recipientId": 4, "quantity": 2, "status": "RESERVED",
  "createdAt": "…", "updatedAt": "…" }
```
`POST /listings/{id}/reservations` returns `201` with `{ "reservation": {…}, "listing": {…updated listing…} }`, so the UI can show the new availability without a second request.

### Errors (all endpoints)
```json
{ "error": { "code": "INSUFFICIENT_QUANTITY", "message": "Only 3 portions left.", "details": { "available": 3 } } }
```

| HTTP | code | when |
|---|---|---|
| 400 | `VALIDATION_ERROR` | bad/missing fields, `pickupEnd` not after `pickupStart`, deadline in the past, quantity < 1 |
| 401 | `UNAUTHORIZED` | no/invalid token |
| 403 | `FORBIDDEN` | wrong role or not the owner |
| 404 | `NOT_FOUND` | unknown id |
| 409 | `INSUFFICIENT_QUANTITY` | reserve more than available |
| 409 | `LISTING_NOT_AVAILABLE` | reserve an expired, cancelled, completed or past-deadline listing |
| 409 | `LISTING_CLOSED` / `LISTING_EXPIRED` | edit a cancelled/completed listing / edit fields after the deadline |
| 409 | `CANCELLATION_NOT_ALLOWED` | the listing has `allow_cancellation = false` (admins may still cancel) |
| 409 | `RESERVATION_NOT_CANCELLABLE` / `PICKUP_DEADLINE_PASSED` | reservation not RESERVED / deadline passed |
| 409 | `RESERVATION_NOT_OPEN` | handoff on a reservation that isn't RESERVED |
| 409 | `QUANTITY_BELOW_RESERVED` | provider edit would drop offered below what's reserved |
| 500 | `INTERNAL_ERROR` | anything else (log details server-side, never in the response) |

### Endpoints added to the PRD list (built in PR #3)
- `PATCH /reservations/{id}` body `{"status":"COLLECTED"|"NO_SHOW"}` (provider of that listing, or admin). Needed for user story 4 ("mark a handoff complete").
- `GET /locations`: lets the browse filter and the provider form fill their dropdowns.

### Auth for the MVP (decided: PR #3 + V004)
The API reads `Authorization: Bearer <token>`, hashes it and finds the user by `users.token_hash`. Roles are checked server-side. The demo tokens are public and listed in `db/seeds/demo_seed.sql` and `frontend/src/auth/demoUsers.ts`:

| id | user | token |
|---|---|---|
| 1 | Demo Admin | `demo-admin` |
| 2 | North Hall Kitchen | `demo-north-kitchen` |
| 3 | Riverside Cafe Staff | `demo-riverside-staff` |
| 4 | Alex | `demo-alex` |
| 5 | Sam | `demo-sam` |
| 6 | Campus Pantry | `demo-pantry` |

### Still open
- **DECIDE (Ashok + Karthik): listing photos.** The form accepts a full image URL, but the API stores S3 keys (`image_key`) and the DB never stores URLs. Until upload-to-S3 is built, the frontend client does **not** send `imageUrl`, so photos entered in the form are not saved. Options: hide the field, or add a presigned-upload endpoint that returns an `image_key`.
- **Confirm (Karthik):** admins can cancel a reservation even when the listing disallows cancellation (support override). Recipients cannot.
- **Note:** `GET /admin/impact` reads `v_impact_totals`, which counts a listing as expired once the Lambda has marked it EXPIRED. Single listings already show `EXPIRED` as soon as the deadline passes.

## 4. SQL recipes for the API

Use parameterized queries only (`$1` style shown). Run each recipe in one transaction.

### Reserve: atomic, no overselling
```sql
BEGIN;
UPDATE listings
   SET quantity_available = quantity_available - $2
 WHERE id = $1
   AND status = 'ACTIVE'
   AND pickup_end > now()
   AND quantity_available >= $2
RETURNING id, quantity_available, status;
-- 0 rows → ROLLBACK, then SELECT status, quantity_available, pickup_end FROM listings WHERE id = $1
--          to choose NOT_FOUND / LISTING_NOT_AVAILABLE / INSUFFICIENT_QUANTITY.
INSERT INTO reservations (listing_id, recipient_id, quantity)
VALUES ($1, $3, $2) RETURNING *;
COMMIT;
```
Why it is safe: the `UPDATE` locks the row. A concurrent reservation waits, then Postgres re-checks the `WHERE` against the new row, so two users can never both take the last portions. The `CHECK (quantity_available >= 0)` constraint is a second guard.

### Cancel a reservation (recipient)
```sql
BEGIN;
UPDATE reservations r
   SET status = 'CANCELLED'
  FROM listings l
 WHERE r.id = $1 AND r.recipient_id = $2 AND r.status = 'RESERVED'
   AND l.id = r.listing_id AND l.allow_cancellation AND l.pickup_end > now()
RETURNING r.listing_id, r.quantity;
-- 0 rows → 404 or 409 CANCELLATION_NOT_ALLOWED
UPDATE listings SET quantity_available = quantity_available + $qty
 WHERE id = $listing_id AND status <> 'CANCELLED';
COMMIT;
```
Before the deadline a listing can only be ACTIVE, FULLY_RESERVED, COMPLETED or CANCELLED. Returning the portions keeps `available = offered − reserved` true, and the trigger turns FULLY_RESERVED back into ACTIVE.

### Provider edits quantity
```sql
UPDATE listings
   SET quantity_offered   = $3,
       quantity_available = quantity_available + ($3 - quantity_offered)
 WHERE id = $1 AND provider_id = $2
   AND status IN ('ACTIVE', 'FULLY_RESERVED')
   AND $3 >= quantity_offered - quantity_available   -- not below reserved
RETURNING *;
```
(Postgres evaluates every `SET` expression against the old row values.)

### Provider cancels a listing
```sql
BEGIN;
UPDATE listings SET status = 'CANCELLED'
 WHERE id = $1 AND provider_id = $2 AND status IN ('ACTIVE','FULLY_RESERVED') RETURNING id;
UPDATE reservations SET status = 'CANCELLED' WHERE listing_id = $1 AND status = 'RESERVED';
COMMIT;
```

### Mark handoff / complete
```sql
UPDATE reservations r SET status = $3            -- 'COLLECTED' or 'NO_SHOW'
  FROM listings l
 WHERE r.id = $1 AND r.status = 'RESERVED' AND l.id = r.listing_id AND l.provider_id = $2
RETURNING r.*;

UPDATE listings SET status = 'COMPLETED'
 WHERE id = $1 AND provider_id = $2 AND status IN ('ACTIVE','FULLY_RESERVED') RETURNING *;
```

### Browse, provider dashboard, impact
```sql
SELECT * FROM v_active_listings
 WHERE ($1::bigint IS NULL OR location_id = $1)
   AND ($2::timestamptz IS NULL OR pickup_end <= $2)
 ORDER BY pickup_end;

SELECT l.*, COALESCE(json_agg(r ORDER BY r.created_at) FILTER (WHERE r.id IS NOT NULL), '[]') AS reservations
  FROM listings l LEFT JOIN reservations r ON r.listing_id = l.id
 WHERE l.provider_id = $1 GROUP BY l.id ORDER BY l.pickup_end DESC;

SELECT * FROM v_impact_totals;   -- GET /admin/impact; label as "Demo/project totals"
```

## 5. Expiry Lambda ↔ everything else

- Runs every 5 minutes (`rate(1 minute)` during the demo via `scripts/expiry/schedule.sh demo`).
- Changes only `listings.status`, and only for rows that are `ACTIVE`/`FULLY_RESERVED` and past `pickup_end`. Re-running it is a no-op.
- Writes one row per run into `expiry_runs` and one JSON log line, e.g.
  `{"event":"expiry_run","expiredCount":1,"expiredListingIds":[7],...}`. Find it with CloudWatch Logs Insights:
  `fields @timestamp, expiredCount, expiredListingIds | filter event = "expiry_run" | sort @timestamp desc`
- It does **not** touch reservations, and it does not send SNS messages: the function sits in private subnets without a NAT gateway, so it cannot reach SNS. Reservation notifications belong in the API on EC2.

## 6. Change process

- Never edit an applied migration; `dbtool.py` refuses to run if a checksum changed. Add `V004__…` instead.
- Any schema or contract change → PR that updates this file, with Karthik (API) and Ashok (frontend) as reviewers.
