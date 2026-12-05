#!/usr/bin/env node
'use strict';

/**
 * Local Postgres for development when Docker isn't available. It's the
 * no-Docker alternative to `docker compose up -d db` and uses the same port,
 * database, user and throwaway password, so .env, db/dbtool.py and the API need
 * no changes. Don't run both at once. Data lives in backend/.local-pg/ (git-ignored).
 *
 *   npm run db:local            # start, apply migrations, load demo data
 *   npm run db:local -- --reset # wipe the local data first
 */
const fs = require('node:fs');
const path = require('node:path');
const EmbeddedPostgres = require('embedded-postgres').default;
const { createPool } = require('../src/db');
const { migrate, seed } = require('./dev-db');

const dataDir = path.resolve(__dirname, '..', '.local-pg');
const port = Number(process.env.DB_PORT ?? 5432);
// Same values as docker-compose.yml (local-only throwaway password).
const user = 'foodrescue';
const password = 'localdev';
const database = 'foodrescue';

(async () => {
  if (process.argv.includes('--reset')) fs.rmSync(dataDir, { recursive: true, force: true });
  const fresh = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, port, user, password, persistent: true });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase(database);

  const pool = createPool({ host: 'localhost', port, user, password, database });
  await migrate(pool, { log: console.log });
  await seed(pool);
  await pool.end();

  console.log(`\nLocal Postgres ready on localhost:${port} (db ${database}, user ${user}). Demo data loaded.`);
  console.log('Press Ctrl+C to stop.');
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
