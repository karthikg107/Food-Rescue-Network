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
with fictional seed data that follows the same rules as the real API, so no
oversold portions, edits can't drop below what's reserved, cancelling only
works before the deadline, and listings expire at their deadline. A yellow
banner shows when demo mode is on, and **Reset demo data** in that banner
reloads the seed data.

To use the real backend, copy `.env.example` to `.env.local` and set:

```
VITE_API_BASE_URL=http://<backend-host>:<port>
VITE_USE_MOCK_API=false
```

`VITE_*` values are built into the public JavaScript bundle. Never put
secrets in them.

## Demo accounts

Login isn't decided yet (PRD section 5), so the header has a **Signed in as**
switcher with fictional accounts: two cafeterias, two students and an admin.
The chosen account is sent to the API in the `X-Demo-User-Id` header. The IDs
are in `src/auth/demoUsers.ts` and must match the database seed data.

| Account | Can do |
|---|---|
| Recipient | Browse, reserve, see and cancel own reservations |
| Provider | Create, edit, cancel and complete own listings; mark reservations collected |
| Admin | Everything a provider can, for all listings, plus the Impact page |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Development server with hot reload |
| `npm test` | Unit tests for form checks and the mock API's rules |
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
- the backend allows this site's origin in CORS.

## Demo walkthrough (PRD section 17, steps 1–3)

1. Signed in as **Demo Student A**, open *Vegetable biryani trays* to show the
   pickup deadline and remaining portions.
2. Reserve 2 portions. The confirmation appears and the remaining count drops.
3. Over-reservation: the form stops you from asking for more than are left.
   To show the **API** rejecting it, open the same listing in two windows,
   reserve most of what's left in one, then submit the larger number in the
   other. The API answers "Only N portions left."
4. Expiry: *Fruit cups* expires 3 minutes after the demo data loads. Press
   **Refresh** on Browse food to see it disappear.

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

The API contract the frontend expects is in `../docs/api-contract.md`.
