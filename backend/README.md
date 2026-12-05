# Food Rescue Network: backend API

Node.js + Express REST API on PostgreSQL, implementing the team contract in
`docs/integration-notes.md` and `docs/api-contract.md`.

- Endpoint reference: [docs/API.md](docs/API.md)
- Deploying to AWS: done by Dereck's [`infra/`](../infra/README.md) on every push to `main`; how the API runs there: [docs/DEPLOY.md](docs/DEPLOY.md)
- Schema, migrations, demo data: [../db/README.md](../db/README.md) (Krishna)

## Run locally

Needs Node.js 22+ and a local Postgres with Krishna's schema and demo data. Pick one:

```bash
# A) Docker, as in db/README.md
docker compose up -d db && python db/dbtool.py migrate && python db/dbtool.py seed --yes

# B) No Docker or Python: a throwaway Postgres from npm, same port and credentials as A
cd backend && npm install
npm install-scripts approve @embedded-postgres/darwin-arm64   # once, if npm skipped its install script (use your platform's package)
npm run db:local          # leave running; applies db/migrations and loads db/seeds/demo_seed.sql
```

Then:

```bash
cd backend
cp .env.example .env      # defaults match both options above
npm run dev               # http://localhost:8080, restarts on change
```

Try it, or point the frontend at it (`VITE_API_BASE_URL=http://localhost:8080`
in `frontend/.env.local`):

```bash
curl localhost:8080/listings
curl -X POST localhost:8080/listings/1/reservations \
  -H 'X-Demo-User: 5' -H 'Content-Type: application/json' -d '{"quantity": 2}'
curl localhost:8080/admin/impact -H 'X-Demo-User: 1'
```

`npm run db:local -- --reset` wipes the local database.

## Tests

```bash
npm test
```

The tests start a temporary Postgres and apply `db/migrations` plus
`db/seeds/demo_seed.sql`. They cover the API rows of `docs/demo-checklist.md`
(A1–A4b, A7, A7b), the response shapes from `frontend/src/api/types.ts`, the
error codes and messages, and races: 10 requests for 8 portions, and 30 for 7.

## Layout

```
src/
  server.js           startup: config, DB password from SSM if configured, graceful shutdown
  app.js              Express app: request logs, security headers, CORS, routes, errors
  auth.js             X-Demo-User identity + role checks (Cognito would replace this file)
  config.js           DB_* variables (same as db/dbtool.py), PORT, CORS, images, SNS
  validation.js       zod schemas with user-readable messages
  serialize.js        SQL column lists, effective status, camelCase JSON, imageUrl <-> S3 key
  services/reservations.js   reserve / cancel / handoff transactions
  routes/listings.js  /listings
  routes/misc.js      /health /locations /reservations /me /provider /admin
  notifier.js         optional SNS message after a reservation
scripts/
  dev-db.js           applies db/migrations + seed for local dev and tests (dbtool-compatible)
  local-db.js         `npm run db:local`
install.sh, start.sh  hooks infra/ uses on EC2: install dependencies, start the API
deploy/               ALTERNATIVE standalone deploy scripts (not for the infra/ stack)
```

## Design notes

- **No overselling:** a single conditional `UPDATE ... WHERE quantity_available >= n`
  (integration-notes section 4). Postgres row locks serialize concurrent
  requests, and the schema's CHECK constraint backs this up.
- **The database owns the rules it can:** the trigger sets ACTIVE/FULLY_RESERVED
  and `updated_at`. Browse reads `v_active_listings` and impact reads
  `v_impact_totals`, so the API, Lambda and checklist share one definition.
- **Expiry never lags in the API:** past-deadline listings report `EXPIRED` and
  refuse changes and reservations, even between Lambda runs.
- **Secrets:** locally they come from `.env` (git-ignored). On EC2 the password is
  fetched from SSM `/frn/db/app-password` at startup and never written to disk.
  SQL is always parameterized.
- **Logs:** one JSON line per request (request ID, method, path, status,
  duration, user ID), with no bodies, query strings or headers.
