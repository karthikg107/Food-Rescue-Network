# API contract (frontend view)

**Status:** draft from the frontend side, for the backend owner to confirm.
This is what `frontend/src/api/httpApi.ts` calls and what
`frontend/src/api/types.ts` expects back. Endpoints marked **added** aren't in
PRD section 9. The frontend needs them, but they can be renamed if both sides
agree.

## Conventions

- JSON in and out. Timestamps are ISO-8601 **UTC** strings, e.g. `2026-12-05T18:30:00.000Z`.
- IDs are strings.
- **Identity (temporary):** each request sends `X-Demo-User-Id: <user id>`.
  The backend looks up the role and enforces it. This will be replaced if
  Cognito is adopted.
- **Errors:** a non-2xx status with this body:
  ```json
  { "error": { "code": "INSUFFICIENT_QUANTITY", "message": "Only 3 portions left." } }
  ```
  The frontend shows `message` to the user as written, so it should be short and
  readable. Codes used so far: `VALIDATION_ERROR` (400), `FORBIDDEN` (403),
  `NOT_FOUND` (404), `INSUFFICIENT_QUANTITY`, `LISTING_UNAVAILABLE`,
  `LISTING_CLOSED`, `QUANTITY_BELOW_RESERVED`, `RESERVATION_CLOSED`,
  `PAST_DEADLINE` (all 409).
- CORS must allow the S3 site origin and the `X-Demo-User-Id` header.

## Shapes

```ts
Listing {
  id, providerId, providerName, locationId, locationName,
  title, description, quantityOffered, quantityAvailable,
  pickupStart, pickupEnd, imageUrl: string | null,
  status: 'ACTIVE' | 'FULLY_RESERVED' | 'EXPIRED' | 'CANCELLED' | 'COMPLETED',
  createdAt, updatedAt
}
Reservation {
  id, listingId, recipientId, recipientName, quantity,
  status: 'RESERVED' | 'CANCELLED' | 'COLLECTED' | 'NO_SHOW',
  createdAt, updatedAt
}
Location { id, name, description }
ImpactTotals { portionsListed, portionsReserved, portionsCollected, portionsExpired }
```

`providerName`, `locationName` and `recipientName` are joined in by the API, so
the frontend doesn't need extra lookups.

## Endpoints

| Method and path | Who | Body | Returns |
|---|---|---|---|
| `GET /health` | anyone | | `200` |
| `GET /locations` **added** | anyone | | `Location[]` |
| `GET /listings?locationId=&availableAt=` | anyone | | `Listing[]`: only `ACTIVE`, `quantityAvailable > 0`, `pickupEnd` in the future. `availableAt` (ISO) keeps listings where `pickupStart <= availableAt < pickupEnd`. Sorted by soonest deadline. |
| `GET /listings/{id}` | anyone | | `Listing` (any status) |
| `POST /listings` | provider, admin | `ListingInput` | `201 Listing`. `quantityAvailable = quantityOffered`, status `ACTIVE`. |
| `PATCH /listings/{id}` | owner, admin | partial `ListingInput`, and/or `{ "status": "CANCELLED" \| "COMPLETED" }` | `Listing`. `409 QUANTITY_BELOW_RESERVED` if `quantityOffered` is below what's held. `409 LISTING_CLOSED` if not `ACTIVE`/`FULLY_RESERVED`. Cancelling also cancels open reservations. |
| `POST /listings/{id}/reservations` | recipient | `{ "quantity": n }` | `201 Reservation`. Must check and decrement **atomically**, e.g. `UPDATE listings SET quantity_available = quantity_available - ? WHERE id = ? AND status = 'ACTIVE' AND quantity_available >= ? AND pickup_end > now()` and check the affected row count. Sets `FULLY_RESERVED` at 0. |
| `DELETE /reservations/{id}` | the recipient, admin | | `Reservation` (status `CANCELLED`). Only if `RESERVED` and before `pickupEnd`. Adds the quantity back if the listing is still open. |
| `PATCH /reservations/{id}` **added** | listing owner, admin | `{ "status": "COLLECTED" }` | `Reservation`. This is the "mark handoff complete" action. |
| `GET /me/reservations` **added** | recipient | | `(Reservation & { listing: Listing })[]`, newest first |
| `GET /provider/listings` | provider (own), admin (all) | | `(Listing & { reservations: Reservation[] })[]` |
| `GET /admin/impact` | admin | | `ImpactTotals` |

`ListingInput`:
`{ title, description, quantityOffered, locationId, pickupStart, pickupEnd, imageUrl | null }`

## Impact definitions (shown on the dashboard)

- **portionsListed:** sum of `quantityOffered` over listings that aren't `CANCELLED`.
- **portionsReserved:** sum of reservation quantities with status `RESERVED` or `COLLECTED`.
- **portionsCollected:** sum of reservation quantities with status `COLLECTED`.
- **portionsExpired:** sum of `quantityAvailable` on `EXPIRED` listings. This
  means the expiry job should **keep** `quantity_available` as it was and only
  change the status.

## Demo users (must match the DB seed)

`u-provider-1` North Hall Cafeteria (PROVIDER), `u-provider-2` Engineering Café
(PROVIDER), `u-recipient-1` Demo Student A, `u-recipient-2` Demo Student B
(RECIPIENT), `u-admin-1` Demo Operator (ADMIN).
