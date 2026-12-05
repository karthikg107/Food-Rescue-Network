# API contract: frontend addendum

**The main contract is `docs/integration-notes.md` section 3** (Krishna, PR #1).
The frontend follows it. This file lists only what the frontend needs on top of
it, and the open questions for the backend owner (Karthik).

The frontend side lives in `frontend/src/api/types.ts` (shapes) and
`frontend/src/api/httpApi.ts` (calls).

## Already adopted from integration-notes

- Numeric IDs (`BIGINT` → JSON number), camelCase JSON, UTC ISO-8601 timestamps.
- Demo identity header `X-Demo-User: <users.id>`; the accounts in the switcher
  are the six seeded users (IDs 1–6).
- `Listing.allowCancellation`: the Cancel button only shows when it's true.
- `POST /listings/{id}/reservations` returns `201 { reservation, listing }`.
- `PATCH /reservations/{id}` with `{ "status": "COLLECTED" | "NO_SHOW" }`.
- `GET /locations`.
- Error body `{ "error": { "code", "message", "details"? } }`. The frontend shows
  `message` to the user as written, so it should be one short, readable sentence.
- Impact totals as in `v_impact_totals`.

## Requests for the API (Karthik to confirm)

| # | Request | Why | If not done |
|---|---|---|---|
| 1 | Add `providerName` to listings and `recipientName` to reservations (join `users.display_name`) | The dashboard and detail pages show who offered or reserved food | Frontend shows the demo account name, or `User #4` |
| 2 | `GET /me/reservations` for the signed-in recipient: `(Reservation & { listing: Listing })[]`, newest first | The "My reservations" page, which recipients need to cancel (user story 3/PRD §7) | That page can't load |
| 3 | `GET /listings?availableAt=<iso>`: listings whose window is open at that time (`pickup_start <= t < pickup_end`) | Students pick a time they can come; "ends before X" answers a different question | Browse falls back to location-only filtering. **Agreed** (Krishna): the window-open rule replaces the old `pickup_end <= $2` recipe in integration-notes §4 |
| 4 | `PATCH /listings/{id}` accepts any of the `ListingInput` fields below and/or `{ "status": "CANCELLED" \| "COMPLETED" }` | Edit, cancel and complete buttons on the provider dashboard | Those buttons fail |
| 5 | `DELETE /reservations/{id}` may return 200 or 204 | Either works; the frontend re-reads the list afterwards | n/a |
| 6 | Handoff on a reservation that isn't `RESERVED` → `409 RESERVATION_NOT_OPEN` | integration-notes doesn't name this case yet | Any 409 message is shown |
| 7 | `GET /admin/impact` returns these camelCase keys: `portionsListed, portionsReserved, portionsCollected, portionsNoShow, portionsExpired, portionsAvailableNow` | The six tiles on the impact page | Tiles show blank |

`ListingInput` (body of `POST /listings`, partial for `PATCH`):

```json
{
  "title": "Veggie wraps",
  "description": "…",
  "quantityOffered": 20,
  "locationId": 1,
  "pickupStart": "2026-12-05T17:30:00.000Z",
  "pickupEnd": "2026-12-05T21:00:00.000Z",
  "imageUrl": null,
  "allowCancellation": true
}
```

`imageUrl` is a full https link for now. If the photo upload to S3 gets built,
this becomes an upload step that returns an `imageKey`.

## Infrastructure (Dereck)

- CORS on the API must allow the S3 site's origin, the methods
  `GET, POST, PATCH, DELETE`, and the headers `Content-Type, X-Demo-User`.
- The S3 website must use `index.html` as both the index and error document.

## Backend answers (Karthik, PR #3)

All seven requests are implemented as asked. Details are in `backend/docs/API.md`.

| # | Answer |
|---|---|
| 1 | Yes. `providerName` on every listing; `recipientName` on reservations. |
| 2 | Yes. `GET /me/reservations`, newest first. |
| 3 | Yes. `availableAt` keeps listings whose window is open then (`pickup_start <= t < pickup_end`). The API doesn't support Krishna's `pickup_end <= $2` filter, because nothing uses it. |
| 4 | Yes. Any `ListingInput` fields and/or `status`, in one request; fields apply first. |
| 5 | `DELETE /reservations/{id}` returns `200 { reservation, listing }`. |
| 6 | Yes. `409 RESERVATION_NOT_OPEN`. |
| 7 | Yes, plus `listingsByStatus`, `listingsTotal` and a `label`. |

Integration-notes items for the backend owner: the `DB_*` variable names, the
`X-Demo-User` header, `PATCH /reservations/{id}` and `GET /locations` are all
adopted as proposed. The API listens on port **8080**.

Two things to know:

- **`imageUrl`**: the API stores S3 keys only (integration-notes section 3). So it
  accepts `https://` links inside the photo bucket (`IMAGE_BASE_URL`) and rejects
  other links with `400`, with a readable message. Until the bucket exists, leave
  the photo empty.
- **Reservations are recipient-only.** That matches the mock; an admin gets 403.
