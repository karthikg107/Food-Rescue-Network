#!/usr/bin/env node
'use strict';

/**
 * Applies db/migrations/*.sql in filename order, once each, recording them in
 * schema_migrations. With --seed it then runs db/seed/seed.sql, which WIPES
 * existing rows (demo databases only).
 *
 *   node scripts/migrate.js           # migrate
 *   node scripts/migrate.js --seed    # migrate, then reset demo data
 *
 * Uses the same DATABASE_URL / PG* / SSM_PARAMETER_PREFIX settings as the API.
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createPool, withTransaction } = require('../src/db');

const DB_DIR = process.env.DB_DIR ?? path.resolve(__dirname, '..', '..', 'db');

async function migrate(pool, { seed = false, log = console.log } = {}) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    filename TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const dir = path.join(DB_DIR, 'migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  const { rows } = await pool.query('SELECT filename FROM schema_migrations');
  const done = new Set(rows.map((r) => r.filename));

  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
    });
    log(`applied ${file}`);
  }

  if (seed) {
    await pool.query(fs.readFileSync(path.join(DB_DIR, 'seed', 'seed.sql'), 'utf8'));
    log('seeded demo data');
  }
}

if (require.main === module) {
  (async () => {
    const { config } = await loadConfig();
    const pool = createPool(config.db);
    try {
      await migrate(pool, { seed: process.argv.includes('--seed') });
      console.log('database is up to date');
    } finally {
      await pool.end();
    }
  })().catch((err) => {
    console.error(`migration failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { migrate };
