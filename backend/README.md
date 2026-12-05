# Food Rescue Network: backend API

Node.js + Express + PostgreSQL REST API for listings, reservations and impact totals.

- API reference: [docs/API.md](docs/API.md)
- Deploying to EC2: [docs/DEPLOY.md](docs/DEPLOY.md)

## Run locally

Needs Node.js 22+. No Docker or local Postgres install: `npm run db:local` runs a
throwaway Postgres 17 from npm.

```bash
cd backend
npm install
npm install-scripts approve @embedded-postgres/darwin-arm64   # once, if npm says install scripts were skipped (use your platform's package)
cp .env.example .env

npm run db:local      # terminal 1: starts Postgres on :5433, migrates, seeds demo data
npm run dev           # terminal 2: API on http://localhost:3000, restarts on change
```

Try it:

```bash
curl localhost:3000/health
curl localhost:3000/listings
curl -X POST localhost:3000/listings/1/reservations \
  -H 'Authorization: Bearer demo-alex' -H 'Content-Type: application/json' \
  -d '{"quantity": 2}'
curl localhost:3000/admin/impact -H 'Authorization: Bearer demo-admin'
```

`npm run db:local -- --reset` wipes the local database. `npm run db:seed` resets
the demo data on whatever database `.env` points at.

## Tests

```bash
npm test
```

The tests run against a real temporary Postgres, on the shared schema
(`db/migrations`) and demo seed (`db/seeds/demo_seed.sql`). They cover the API side
of the PRD section 14 acceptance checks, named after the IDs in
`docs/demo-checklist.md` (A1–A7), including 25 concurrent reservations racing for
7 portions (exactly 7 succeed) and log output never containing tokens or bodies.

For the whole stack (DB tool, API, frontend client, expiry Lambda) run
`scripts/e2e-local.sh` from the repo root; it needs only Docker.

## Layout

```
src/
  server.js            startup: config (env or SSM Parameter Store), pool, graceful shutdown
  app.js               Express app: request logging, security headers, CORS, routes, errors
  auth.js              demo bearer-token auth + role checks (Cognito swaps in here)
  validation.js        zod schemas for every body and query
  serialize.js         SQL column lists, effective status, JSON shapes
  services/reservations.js   atomic reserve / cancel / handoff transactions
  routes/listings.js   /listings
  routes/misc.js       /health /locations /reservations /me /provider /admin
  notifier.js          optional SNS reservation notification
scripts/
  migrate.js           applies ../db/migrations (V###__*.sql, shares dbtool.py's history), --seed loads ../db/seeds/demo_seed.sql
  local-db.js          local Postgres for development
deploy/
  deploy.sh            package -> S3 -> SSM Run Command -> health check
  remote-install.sh    runs on EC2: install release, restart, roll back on failure
  bootstrap-ec2.sh     one-time instance setup
  food-rescue-api.service   systemd unit
```

## Design notes

- **No overselling.** A reservation is a single conditional
  `UPDATE ... SET quantity_available = quantity_available - n WHERE quantity_available >= n AND status = 'ACTIVE' AND pickup_end > now()`.
  Postgres row locking serializes concurrent attempts. A `CHECK (quantity_available >= 0)` constraint backs it up.
- **Expiry never lags in the API.** Past-deadline listings show as `EXPIRED` and
  refuse reservations even before the scheduled Lambda writes the status.
- **Secrets.** Locally they come from `.env` (git-ignored). On EC2 they come from SSM
  Parameter Store (`SSM_PARAMETER_PREFIX`), read at startup and never written to disk.
- **SQL.** Queries are always parameterized; user input is never interpolated into SQL.
- **Logging.** One JSON line per request (request ID, method, path, status,
  duration, user ID). Logs never contain bodies, query strings, headers or tokens.
