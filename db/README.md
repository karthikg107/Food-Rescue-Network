# Database

PostgreSQL schema, migrations and fictional demo data for Food Rescue Network.

```
db/
  migrations/   V001 schema + triggers + indexes, V002 views, V003 expiry_lambda login,
                V004 users.token_hash (API demo sign-in)
  seeds/        demo_seed.sql (DESTRUCTIVE reload), short_lived_listing.sql (expiry demo)
  checks/       consistency_checks.sql (each query must return 0 rows)
  dbtool.py     migrate | status | seed | run FILE | check | impact
```

## Local setup

```bash
docker compose up -d db                 # Postgres 16 on localhost:5432 (see docker-compose.yml)
pip install pg8000
export DB_PASSWORD=localdev             # matches docker-compose.yml; local only
python db/dbtool.py migrate
python db/dbtool.py seed --yes
python db/dbtool.py check
```

No Docker? Any local PostgreSQL 15+ works: create database `foodrescue` and user `foodrescue`, then set `DB_*` variables.

## On AWS (RDS is private)

Run from the backend EC2 instance, which is inside the VPC:

```bash
export DB_HOST=<rds-endpoint> DB_NAME=foodrescue DB_USER=<app user> DB_SSL=verify \
       DB_SSL_CA=/path/to/global-bundle.pem
export DB_PASSWORD="$(aws ssm get-parameter --name /frn/db/app-password --with-decryption \
                      --query Parameter.Value --output text)"
python3 db/dbtool.py migrate
```

Never commit passwords. `dbtool.py` reads them only from the environment.

## Tables

| table | purpose |
|---|---|
| `locations` | cafeterias / pickup points |
| `users` | demo accounts with role `PROVIDER` / `RECIPIENT` / `ADMIN`; providers belong to one location |
| `listings` | surplus food; `quantity_available` is enforced to stay in `0..quantity_offered` |
| `reservations` | portions held by a recipient |
| `expiry_runs` | one row per expiry Lambda run (count + listing ids) |
| `schema_migrations` | applied migration versions and checksums (written by `dbtool.py` or `backend/scripts/migrate.js`, which are compatible) |

Views: `v_active_listings` (browse rule), `v_impact_totals` (admin dashboard, also behind `GET /admin/impact`).

Demo accounts sign in to the API with public tokens (`demo-admin`, `demo-north-kitchen`,
`demo-riverside-staff`, `demo-alex`, `demo-sam`, `demo-pantry`); the seed stores only their
SHA-256 in `users.token_hash`. See integration-notes §3.

Whole-stack check with Docker only: `scripts/e2e-local.sh` (migrate, seed, API, frontend
client, expiry Lambda, checklist A1–A7).
See [docs/integration-notes.md](../docs/integration-notes.md) for status rules and API SQL recipes.
