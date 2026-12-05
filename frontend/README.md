# Food Rescue Network: frontend

A React + TypeScript single-page app built with Vite. It has the browse,
listing detail and reservation, provider form and dashboard, recipient
reservations, and admin impact screens (PRD sections 6 and 8).

## Run it locally

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

With no API URL set, the app runs in **demo mode**: an in-browser mock API
loaded with the same data as `db/seeds/demo_seed.sql` and following the same
rules as the database (no overselling, edits can't drop below what's reserved,
cancelling only where the listing allows it and before the deadline, listings
expire at their deadline). Its totals match `docs/demo-checklist.md`.

A yellow banner shows when demo mode is on. It has two buttons:
- **Reset demo data** reloads the seed.
- **Add 3-minute demo listing** does the same as `db/seeds/short_lived_listing.sql`.

To use the real backend, copy `.env.example` to `.env.local` and set:

```
VITE_API_BASE_URL=http://<backend-host>:<port>
VITE_USE_MOCK_API=false
```

`VITE_*` values are built into the public JavaScript bundle. Never put
secrets in them.

## Demo accounts

Login isn't decided yet (PRD section 5), so the header has a **Signed in as**
switcher with the six seeded accounts. The chosen account's ID is sent to the
API in the `X-Demo-User` header. The list is in `src/auth/demoUsers.ts` and
must match `db/seeds/demo_seed.sql`.

| ID | Account | Role | Can do |
|---|---|---|---|
| 1 | Demo Admin | Admin | Everything a provider can, for all listings, plus the Impact page |
| 2 | North Hall Kitchen | Provider | Create, edit, cancel and complete own listings; record collected or no-show |
| 3 | Riverside Cafe Staff | Provider | Same, for Riverside Cafe |
| 4–6 | Alex, Sam, Campus Pantry | Recipient | Browse, reserve, see own reservations, cancel where allowed |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm test` | Unit tests for form checks, and the mock API checked against the database acceptance checklist |
| `npm run lint` | Lint with oxlint |
| `npm run build` | Type-check and build to `dist/` |
| `./scripts/deploy-frontend.sh` | Test, build and upload `dist/` to S3 (see below) |

## Deploy to S3

```bash
FRONTEND_BUCKET=<bucket> VITE_API_BASE_URL=http://<api-host>:<port> ./scripts/deploy-frontend.sh
```

The script refuses to run without an API URL unless `ALLOW_MOCK_DEPLOY=1` is
set. Hashed asset files get a one-year cache, and `index.html` is always
revalidated, so a new deploy shows up on the next page load.

The infrastructure owner needs to set up the bucket so that:
- static website hosting uses `index.html` as **both** the index and error
  document, so refreshing a page such as `/listings/abc` still works;
- the bucket holds only the built site files;
- the backend allows this site's origin and the `X-Demo-User` header in CORS.

## Demo walkthrough (PRD section 17, steps 1–3)

1. Signed in as **Sam (demo student)**, open *Veggie wraps* to show the pickup
   deadline and the 17 portions left.
2. Reserve 2 portions. The confirmation appears and the count drops to 15.
3. Over-reservation: the form stops you from asking for more than are left.
   To show the **API** rejecting it, open the same listing in two windows,
   reserve most of what's left in one, then submit the larger number in the
   other. The API answers "Only N portions left."
4. Expiry: in demo mode, use **Add 3-minute demo listing**; against the real
   system, run `db/seeds/short_lived_listing.sql`. After the deadline, press
   **Refresh** on Browse food to see it disappear.

## Accessibility

Aimed at WCAG 2.2 AA. What's in place, so changes keep it:

- **Keyboard:** a "Skip to main content" link; after moving to another page, focus goes to the
  start of the new content. Results of actions (reserved, cancelled, collected) take focus and are
  read out. The in-place "are you sure?" questions (`ConfirmAction`) keep focus, and Escape closes them.
- **Screen readers:** each page sets the tab title (`useDocumentTitle`). Form fields use `Field`, so
  hints and errors are linked to the field instead of read as part of its name. Buttons repeated per
  row say which listing or recipient they're for.
- **Colour:** text is at least 4.5:1, and input and button borders are at least 3:1.
- **Small screens:** no page scrolls sideways at 320px wide; the reservations table scrolls inside its box.
- **Lint:** `jsx-a11y` rules run in `npm run lint` and in the pull request checks.

To check by hand: use the app with only the keyboard, and with VoiceOver (Cmd+F5 on a Mac).

## Code layout

```
src/
  api/          types.ts (shared shapes), httpApi.ts (real API), mockApi.ts (demo mode)
  auth/         demo accounts and the signed-in user context
  components/   layout, status badges, loading/empty/error/notice states
  lib/          time formatting (UTC to local), form checks, data loading hooks
  pages/        one file per screen
scripts/        deploy-frontend.sh
```

The API contract is `../docs/integration-notes.md` section 3. What the frontend
needs on top of it is in `../docs/api-contract.md`.
