# Food Rescue Network API: reference

This is the backend's implementation of the team contract:

- `docs/integration-notes.md` section 3 (Krishna): shapes, error codes, status rules.
- `docs/api-contract.md` (Ashok): what the frontend needs on top.
- `frontend/src/api/types.ts`: the TypeScript shapes the frontend uses.

If this file and those disagree, the contract wins. Fix whichever is wrong in
a PR, with the other owners as reviewers.

Base URL: `http://localhost:8080` locally. On AWS it's the stack output `ApiBaseUrl`,
`http://<ec2-public-dns>/api`: nginx removes the `/api` prefix before passing requests on, so the paths below are unchanged.
JSON in camelCase. IDs are JSON numbers. Timestamps are UTC ISO-8601 (`2026-12-05T18:30:00.000Z`).
Successful responses are the bare object or array, with no wrapper.

## Identity

Send `X-Demo-User: <users.id>`. The API looks up the role in `users`. Seeded accounts
(`db/seeds/demo_seed.sql`): 1 admin; 2 and 3 providers (North Hall, Riverside);
4, 5 and 6 recipients.

This is demo identity, **not authentication**: anyone who can reach the API can
act as any account. Keep the demo environment controlled. Cognito would replace
`src/auth.js` only.

Public endpoints work without the header: `/health`, `/locations`, `GET /listings`,
`GET /listings/{id}`.

## Errors

```json
{ "error": { "code": "INSUFFICIENT_QUANTITY", "message": "Only 3 portions left.", "details": { "available": 3 } } }
```

`message` is one readable sentence the UI can show as written. `details` is optional.

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad/missing/unknown fields, bad JSON, bad query. `details` is `[{field, message}]` |
| 401 | `UNAUTHENTICATED` | Missing or unknown `X-Demo-User` on a protected endpoint |
| 403 | `FORBIDDEN` | Wrong role, or not your listing |
| 404 | `NOT_FOUND` | Unknown ID or route; also someone else's reservation |
| 409 | `INSUFFICIENT_QUANTITY` | Asked for more than is left. `details: {available}` |
| 409 | `LISTING_NOT_ACTIVE` | Reserve or edit an expired, cancelled, completed or past-deadline listing |
| 409 | `CANCELLATION_NOT_ALLOWED` | Reservation not RESERVED, deadline passed, or listing disallows cancelling |
| 409 | `QUANTITY_BELOW_RESERVED` | Edit would drop `quantityOffered` below what's reserved. `details: {reserved}` |
| 409 | `RESERVATION_NOT_OPEN` | Handoff on a reservation that isn't RESERVED |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 32 KB |
| 500 | `INTERNAL` | Anything else; details go to the server log only (matched by the `X-Request-Id` header) |

## Shapes

**Listing**:
```json
{ "id": 1, "providerId": 2, "providerName": "North Hall Kitchen", "locationId": 1, "locationName": "North Hall Dining",
  "title": "Veggie wraps", "description": "…", "quantityOffered": 20, "quantityAvailable": 17,
  "pickupStart": "…", "pickupEnd": "…", "imageUrl": null, "allowCancellation": true, "status": "ACTIVE",
  "createdAt": "…", "updatedAt": "…" }
```
`status` reads `EXPIRED` once `pickupEnd` has passed, even before the expiry
Lambda has updated the row.

**Reservation**: `{ "id", "listingId", "recipientId", "recipientName", "quantity", "status", "createdAt", "updatedAt" }`.

**ListingInput** (body of `POST /listings`; any subset for `PATCH`):
```json
{ "title": "Veggie wraps", "description": "…", "quantityOffered": 20, "locationId": 1,
  "pickupStart": "2026-12-05T17:30:00.000Z", "pickupEnd": "2026-12-05T21:00:00.000Z",
  "imageUrl": null, "allowCancellation": true }
```
Rules: `title` 1–120 characters; `description` ≤2000 (optional); `quantityOffered`
1–1000; `locationId` must be an active location; `pickupStart` optional on create
(defaults to now); `pickupEnd` in the future and after `pickupStart`;
`allowCancellation` defaults to true. Unknown fields are rejected.

**imageUrl**: the database stores S3 keys, never URLs. The API accepts
`https://` links inside the photo bucket (`IMAGE_BASE_URL`), stores the key, and
returns `IMAGE_BASE_URL + key`. Other links get `400`. Until a bucket is
configured, only `null` is accepted.

## Endpoints

| Method | Path | Who | Returns |
|---|---|---|---|
| GET | `/health` | public | `200 {status, db, version, uptimeSeconds, time}`, or `503` when the DB is down |
| GET | `/locations` | public | `Location[]` (`{id, name, description}`), active only |
| GET | `/listings?locationId=&availableAt=` | public | `Listing[]` from `v_active_listings`, soonest deadline first. `availableAt`: pickup window open then (`pickupStart <= t < pickupEnd`) |
| GET | `/listings/{id}` | public | `Listing`, any status |
| POST | `/listings` | PROVIDER, ADMIN | `201 Listing`. An admin creates as themselves, or adds `providerId` to create for a provider |
| PATCH | `/listings/{id}` | owner, ADMIN | `Listing`. Any ListingInput fields and/or `status: CANCELLED \| COMPLETED`; fields apply first. Only ACTIVE/FULLY_RESERVED listings before the deadline can change. CANCELLED also cancels open reservations |
| POST | `/listings/{id}/reservations` | RECIPIENT | `201 {reservation, listing}`. `{quantity}` 1–100. Atomic, so it never oversells |
| DELETE | `/reservations/{id}` | own RECIPIENT, ADMIN | `200 {reservation, listing}`. Portions go back unless the listing was cancelled |
| PATCH | `/reservations/{id}` | listing's PROVIDER, ADMIN | `Reservation`. `{status: COLLECTED \| NO_SHOW}`, only from RESERVED |
| GET | `/me` | any user | `{id, displayName, role, locationId}` |
| GET | `/me/reservations` | any user | `(Reservation & {listing})[]`, newest first |
| GET | `/provider/listings` | PROVIDER, ADMIN | `(Listing & {reservations})[]`, every status, latest deadline first. Admin: all listings, or `?providerId=` |
| GET | `/admin/impact` | ADMIN | `v_impact_totals` in camelCase, below |

**Impact**:
```json
{ "label": "Demo/project totals (fictional data, counted in portions)",
  "portionsListed": 72, "portionsReserved": 27, "portionsCollected": 12, "portionsNoShow": 2,
  "portionsExpired": 11, "portionsAvailableNow": 25,
  "listingsByStatus": { "ACTIVE": 3, "FULLY_RESERVED": 1, "EXPIRED": 1, "CANCELLED": 1, "COMPLETED": 1 },
  "listingsTotal": 7, "generatedAt": "…" }
```
These are the freshly seeded values in `docs/demo-checklist.md`. The figures
come straight from the view, so they count the statuses stored in the database.
Listing 7 counts as ACTIVE until the Lambda runs; after that, `portionsExpired` is 20.

## Notifications

After a reservation commits, the API publishes a short message to SNS if
`SNS_TOPIC_ARN` is set. The message contains listing details only, no recipient
data. A failed publish is logged and never fails the reservation. The expiry
Lambda can't reach SNS, so this is the project's only notification path.

On the `infra/` stack this is currently **off**: the API service has no AWS
credentials (by design) and `SNS_TOPIC_ARN` isn't set, so the API logs
`notification_skipped`. See `DEPLOY.md`.
