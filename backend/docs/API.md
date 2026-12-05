# Food Rescue Network API

REST API for the PRD's listing and reservation workflow. JSON in, JSON out. All
timestamps are ISO-8601 in UTC (`2026-12-05T18:00:00.000Z`). Show them in the
user's local time in the frontend.

Base URL: `http://localhost:3000` locally, or the EC2 instance's address in AWS.

## Authentication

Send a bearer token: `Authorization: Bearer <token>`.

For the MVP, users are seeded demo accounts (`db/seeds/demo_seed.sql`). The
database stores only SHA-256 hashes of their tokens (`users.token_hash`, migration V004):

| Token | User | Role |
|---|---|---|
| `demo-admin` | Demo Admin (id 1) | ADMIN |
| `demo-north-kitchen` | North Hall Kitchen (id 2, North Hall Dining) | PROVIDER |
| `demo-riverside-staff` | Riverside Cafe Staff (id 3, Riverside Cafe) | PROVIDER |
| `demo-alex` | Alex (id 4) | RECIPIENT |
| `demo-sam` | Sam (id 5) | RECIPIENT |
| `demo-pantry` | Campus Pantry (id 6) | RECIPIENT |

These tokens are public demo credentials, so keep the demo environment
controlled. To move to Cognito, change only `src/auth.js` (see the comment there).

Endpoints marked *public* need no token. A missing or invalid token on a protected
endpoint returns `401`, and the wrong role returns `403`.

## Errors

Every error uses one shape:

```json
{ "error": { "code": "INSUFFICIENT_QUANTITY", "message": "Only 3 portion(s) are left; you asked for 5." } }
```

Validation errors (`400 VALIDATION_ERROR`) add `details: [{ "field": "pickup_end", "message": "..." }]`.

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad or missing fields, unknown fields, bad query params |
| 400 | `INVALID_JSON` | Body isn't valid JSON |
| 401 | `UNAUTHORIZED` | No token, or the token is invalid |
| 403 | `FORBIDDEN` | Wrong role, or not your listing/reservation |
| 404 | `NOT_FOUND` | Unknown ID or route |
| 409 | `INSUFFICIENT_QUANTITY` | Asked for more portions than remain |
| 409 | `LISTING_NOT_AVAILABLE` | Listing is EXPIRED, CANCELLED or COMPLETED |
| 409 | `QUANTITY_BELOW_RESERVED` | Edit would drop quantity below portions already reserved |
| 409 | `LISTING_CLOSED` | Listing is CANCELLED/COMPLETED and can't change |
| 409 | `LISTING_EXPIRED` | Deadline passed; only `status` COMPLETED/CANCELLED allowed |
| 409 | `RESERVATION_NOT_CANCELLABLE` | Reservation is not in RESERVED |
| 409 | `CANCELLATION_NOT_ALLOWED` | The listing has `allow_cancellation: false` (admins may still cancel) |
| 409 | `PICKUP_DEADLINE_PASSED` | Too late to cancel |
| 409 | `RESERVATION_NOT_OPEN` | Handoff already recorded |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 32 KB |
| 500 | `INTERNAL_ERROR` | Bug; details are in the server log under the response's `X-Request-Id` |

Every response carries an `X-Request-Id` header that matches the server log line.

## Statuses

Listing: `ACTIVE`, `FULLY_RESERVED`, `EXPIRED`, `CANCELLED`, `COMPLETED`.
Reservation: `RESERVED`, `CANCELLED`, `COLLECTED`, `NO_SHOW`.

When a listing's `pickup_end` has passed, the API reports it as `EXPIRED` and
refuses reservations, even if the expiry Lambda hasn't yet written `EXPIRED` to
the row.

## Listing object

```json
{
  "id": 1,
  "title": "Vegetable pasta trays",
  "description": "Penne with roasted vegetables. Bring a container.",
  "status": "ACTIVE",
  "quantity_offered": 20,
  "quantity_available": 18,
  "quantity_reserved": 2,
  "pickup_start": "2026-12-05T16:00:00.000Z",
  "pickup_end": "2026-12-05T19:30:00.000Z",
  "location": { "id": 1, "name": "North Hall", "description": "Ground floor pickup counter, north entrance" },
  "provider": { "id": 2, "name": "North Hall Cafeteria" },
  "allow_cancellation": true,
  "image_key": "listings/1/photo.jpg",
  "image_url": "https://<bucket>.s3.<region>.amazonaws.com/listings/1/photo.jpg",
  "created_at": "...",
  "updated_at": "..."
}
```

`quantity_reserved` = offered − available. It counts reserved, collected and
no-show portions. `image_url` is `null` unless `IMAGE_BASE_URL` is configured and
the listing has an `image_key`.

## Endpoints

### `GET /health` (public)
`200 {"status":"ok","db":"ok","version":"...","uptime_s":12,"time":"..."}`, or
`503` with `"db":"unavailable"` when the database can't be reached.

### `GET /locations` (public)
Active pickup locations: `{"data":[{"id":1,"name":"North Hall","description":"..."}]}`.

### `GET /listings` (public)
The default browse view: `ACTIVE` listings that still have portions and a future
deadline, soonest deadline first.

| Query | Meaning |
|---|---|
| `location_id` | Only this location |
| `pickup_after` | ISO time; pickup window ends at or after it |
| `pickup_before` | ISO time; pickup window starts at or before it |
| `limit` | 1–100, default 50 |
| `offset` | default 0 |

Response: `{"data":[Listing...], "page":{"limit":50,"offset":0,"has_more":false}}`.

### `GET /listings/{id}` (public)
`{"data": Listing}` for any status.

### `POST /listings` (PROVIDER, ADMIN)
```json
{
  "title": "Bagels",                      // required, 1–120 chars
  "description": "Assorted",              // optional, ≤2000 chars
  "quantity_offered": 12,                 // required, 1–1000
  "location_id": 1,                       // required, active location
  "pickup_start": "2026-12-05T17:00:00Z", // optional, defaults to now; before pickup_end
  "pickup_end": "2026-12-05T19:00:00Z",   // required, in the future
  "image_key": "listings/abc.jpg",        // optional S3 key
  "allow_cancellation": true,             // optional, default true: may recipients cancel?
  "provider_id": 2                        // ADMIN only, and required for admins
}
```
`201` with `{"data": Listing}` and a `Location` header. Unknown fields are rejected.

### `PATCH /listings/{id}` (owner PROVIDER, ADMIN)
Send any of `title`, `description`, `quantity_offered`, `location_id`, `allow_cancellation`,
`pickup_start`, `pickup_end`, `image_key` (null clears it). Or close the listing
with **only** `{"status":"CANCELLED"}` or `{"status":"COMPLETED"}`.

- `quantity_offered` can't go below the portions already reserved
  (`409 QUANTITY_BELOW_RESERVED`). Availability is recalculated, and the status
  switches between ACTIVE and FULLY_RESERVED to match.
- `CANCELLED` also cancels the listing's open (`RESERVED`) reservations.
- After the deadline only the status change is allowed. CANCELLED and COMPLETED
  listings are final.

`200 {"data": Listing}`.

### `POST /listings/{id}/reservations` (RECIPIENT, ADMIN)
`{"quantity": 2}` (1–100). Checks and decrements availability atomically, so
concurrent requests can never oversell. Taking the last portion sets the listing
to FULLY_RESERVED.

`201`:
```json
{ "data": { "reservation": { "id": 7, "listing_id": 1, "recipient_id": 4, "quantity": 2, "status": "RESERVED", "created_at": "...", "updated_at": "..." },
            "listing": Listing } }
```
After the commit, the API publishes an SNS message if `SNS_TOPIC_ARN` is set.
Notification failures never fail the reservation.

### `DELETE /reservations/{id}` (own reservation as RECIPIENT, or ADMIN)
Cancels a `RESERVED` reservation before the pickup deadline. If the listing is
still open, its portions are returned (a FULLY_RESERVED listing goes back to ACTIVE).

`200 {"data":{"reservation":{...,"status":"CANCELLED"},"quantity_restored":2}}`.

### `PATCH /reservations/{id}` (listing's PROVIDER, ADMIN)
Records the handoff: `{"status":"COLLECTED"}` or `{"status":"NO_SHOW"}`. Only
from `RESERVED`. This works after the deadline but not on a cancelled listing.
`200 {"data": Reservation}`.

### `GET /me` (any signed-in user)
`{"data":{"id":4,"display_name":"Alex","role":"RECIPIENT"}}`. Use it to decide which screens to show.

### `GET /me/reservations` (any signed-in user)
The user's reservations, newest first (up to 200):
```json
{ "data": [ { "id": 1, "listing_id": 1, "recipient_id": 4, "quantity": 2, "status": "RESERVED", "can_cancel": true,
              "created_at": "...", "updated_at": "...", "listing": Listing } ] }
```

### `GET /provider/listings` (PROVIDER, ADMIN)
The provider's listings in every status, latest deadline first. Each listing
carries its reservations:
`{"data":[{...Listing, "reservations":[{...Reservation, "recipient_name":"Alex"}]}]}`.
Query: `status` (filters on the reported status). Admins can add `provider_id`;
without it, they see every listing.

### `GET /admin/impact` (ADMIN)
```json
{ "data": {
  "label": "Demo/project totals (fictional data, counted in portions)",
  "portions_listed": 72,
  "portions_reserved": 27,
  "portions_collected": 12,
  "portions_no_show": 2,
  "portions_expired": 20,
  "portions_available_now": 25,
  "listings": 7,
  "listings_by_status": { "ACTIVE": 2, "FULLY_RESERVED": 1, "EXPIRED": 2, "CANCELLED": 1, "COMPLETED": 1 },
  "generated_at": "..."
} }
```
(Fresh demo seed after one expiry run.) The figures come from the database view
`v_impact_totals` (db/migrations/V002), the same one `dbtool.py impact` and the
demo checklist use. *Listed* = `quantity_offered` of listings that aren't cancelled.
*Reserved* = reservations not cancelled (reserved, collected and no-show).
*Expired* = portions still available when the expiry job marked a listing EXPIRED.
*Available now* = what recipients can reserve right now. Statuses are the stored
ones, so a listing past its deadline counts as expired once the Lambda has run.
Totals are in portions only; the API doesn't convert them to weight or carbon.

## Notes for teammates

**Frontend (Ashok)**
- Set the API base URL from your `.env` (e.g. `VITE_API_URL`). The API's
  `CORS_ORIGINS` must include your dev server and S3 site origins.
- For the demo, a "sign in as" picker that stores one of the tokens above is enough.
- Reservation response = the new reservation plus the updated listing, so you can
  refresh the card without another request.
- Show `error.message` to users; branch on `error.code`.

**Database and expiry Lambda (Krishna)**
- Done in the integration branch: the API runs on the shared `db/migrations`
  (V001–V004) and `db/seeds/demo_seed.sql`; `scripts/migrate.js` shares
  `dbtool.py`'s migration history. Add new `V###__name.sql` files rather than
  editing applied ones. The API relies on the column names in `src/serialize.js`
  and `src/routes`.
- An idempotent expiry update compatible with the API:
  ```sql
  UPDATE listings SET status = 'EXPIRED', updated_at = now()
   WHERE status IN ('ACTIVE', 'FULLY_RESERVED') AND pickup_end <= now();
  ```
  The affected row count is the "number processed" to log. Run it again and it
  touches nothing: EXPIRED, CANCELLED and COMPLETED rows never match.

**Infrastructure (Dereck)**: see [DEPLOY.md](DEPLOY.md).
