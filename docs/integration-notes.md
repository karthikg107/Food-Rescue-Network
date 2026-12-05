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

## 3. API contract (proposal for Karthik + Ashok)

JSON uses camelCase. Timestamps are UTC ISO-8601, e.g. `"2026-12-05T18:30:00Z"`.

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
| 401 | `UNAUTHENTICATED` | no/invalid user |
| 403 | `FORBIDDEN` | wrong role or not the owner |
| 404 | `NOT_FOUND` | unknown id |
| 409 | `INSUFFICIENT_QUANTITY` | reserve more than available |
| 409 | `LISTING_NOT_ACTIVE` | reserve/edit an expired, cancelled, completed or past-deadline listing |
| 409 | `CANCELLATION_NOT_ALLOWED` | reservation not RESERVED, past deadline, or listing disallows it |
| 409 | `QUANTITY_BELOW_RESERVED` | provider edit would drop offered below what's reserved |
| 500 | `INTERNAL` | anything else (log details server-side, never in the response) |

### Endpoints added to the PRD list (DECIDE: Karthik)
- `PATCH /reservations/{id}` body `{"status":"COLLECTED"|"NO_SHOW"}` (provider of that listing, or admin). Needed for user story 4 ("mark a handoff complete").
- `GET /locations`: lets the browse filter and the provider form fill their dropdowns.

### Auth for the MVP (DECIDE: team)
If Cognito isn't ready, the API accepts the header `X-Demo-User: <users.id>` and looks the role up in `users`. Admin endpoints check `role = 'ADMIN'` server-side. The frontend user switcher only lists the seeded demo accounts.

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
--          to choose NOT_FOUND / LISTING_NOT_ACTIVE / INSUFFICIENT_QUANTITY.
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
