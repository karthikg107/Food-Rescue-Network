#!/usr/bin/env node
'use strict';

/**
 * Applies the shared migrations in db/migrations (V###__name.sql) in version
 * order, once each. With --seed it then loads db/seeds/demo_seed.sql, which
 * WIPES existing rows (demo databases only).
 *
 *   node scripts/migrate.js           # migrate
 *   node scripts/migrate.js --seed    # migrate, then reset demo data
 *
 * Kept compatible with db/dbtool.py: same schema_migrations table, same
 * checksum (SHA-256 of the file with CRLF normalised to LF) and same advisory
 * lock, so either tool can be used on the same database. Like dbtool, it refuses
 * to continue if an applied migration was edited afterwards.
 *
 * Uses the same DATABASE_URL / PG* / SSM_PARAMETER_PREFIX settings as the API.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createPool, withTransaction } = require('../src/db');

const DB_DIR = process.env.DB_DIR ?? path.resolve(__dirname, '..', '..', 'db');
const MIGRATION_RE = /^V(\d{3,})__[\w-]+\.sql$/;
const LOCK_KEY = 74201001; // same advisory-lock id as db/dbtool.py

const checksum = (buf) => crypto.createHash('sha256')
  .update(Buffer.from(buf.toString('binary').replace(/\r\n/g, '\n'), 'binary'))
  .digest('hex');

function migrationFiles(dir) {
  const found = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((file) => {
    const m = MIGRATION_RE.exec(file);
    if (!m) throw new Error(`Bad migration file name: ${file} (expected V###__name.sql)`);
    return { version: m[1], file };
  });
  if (new Set(found.map((f) => f.version)).size !== found.length) {
    throw new Error('Duplicate migration version numbers in db/migrations');
  }
  return found;
}

async function migrate(pool, { seed = false, log = console.log } = {}) {
  const dir = path.join(DB_DIR, 'migrations');
  const files = migrationFiles(dir);
  const lock = await pool.connect();
  try {
    await lock.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await lock.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      filename   TEXT NOT NULL,
      checksum   TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const { rows } = await lock.query('SELECT version, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.version, r.checksum]));

    for (const { version, file } of files) {
      const raw = fs.readFileSync(path.join(dir, file));
      const digest = checksum(raw);
      if (applied.has(version)) {
        if (applied.get(version) !== digest) {
          throw new Error(`${file} changed after it was applied. Add a new migration instead of editing an old one.`);
        }
        continue;
      }
      await withTransaction(pool, async (client) => {
        await client.query(raw.toString('utf8'));
        await client.query(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
          [version, file, digest]);
      });
      log(`applied ${file}`);
    }
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    lock.release();
  }

  if (seed) {
    await pool.query(fs.readFileSync(path.join(DB_DIR, 'seeds', 'demo_seed.sql'), 'utf8'));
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

module.exports = { migrate, checksum };
