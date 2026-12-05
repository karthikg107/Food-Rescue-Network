#!/usr/bin/env node
'use strict';

/**
 * Runs a throwaway local Postgres 17 on port 5433 (no Docker needed), applies
 * migrations and seeds demo data. Data lives in backend/.local-pg/ (git-ignored).
 * Leave it running in one terminal and start the API (`npm run dev`) in another.
 *
 *   npm run db:local            # start, migrate, seed
 *   npm run db:local -- --reset # delete local data first
 */
const fs = require('node:fs');
const path = require('node:path');
const EmbeddedPostgres = require('embedded-postgres').default;
const { createPool } = require('../src/db');
const { migrate } = require('./migrate');

const dataDir = path.resolve(__dirname, '..', '.local-pg');
const port = Number(process.env.PGPORT ?? 5433);

(async () => {
  if (process.argv.includes('--reset')) fs.rmSync(dataDir, { recursive: true, force: true });
  const fresh = !fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir, port, user: 'postgres', password: 'postgres', persistent: true,
  });
  if (fresh) await pg.initialise();
  await pg.start();
  if (fresh) await pg.createDatabase('food_rescue');

  const pool = createPool({
    host: 'localhost', port, user: 'postgres', password: 'postgres', database: 'food_rescue',
  });
  await migrate(pool, { seed: true });
  await pool.end();

  console.log(`\nLocal Postgres ready: postgres://postgres:postgres@localhost:${port}/food_rescue`);
  console.log('Press Ctrl+C to stop.');
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
