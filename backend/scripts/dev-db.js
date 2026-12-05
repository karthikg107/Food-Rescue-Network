'use strict';

/**
 * Development and test helper: applies db/migrations/V###__*.sql and loads
 * db/seeds/demo_seed.sql from Node, so the backend can be run and tested
 * without Python.
 *
 * db/dbtool.py (Krishna) stays the official tool, and the only one to use on
 * RDS. This helper writes schema_migrations rows in dbtool's format (version,
 * filename, SHA-256 checksum of the LF-normalized file), so dbtool.py works
 * against the same database afterwards.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { withTransaction } = require('../src/db');

const DB_DIR = path.resolve(__dirname, '..', '..', 'db');
const MIGRATION_RE = /^V(\d{3,})__[\w-]+\.sql$/;

const checksum = (buf) => crypto.createHash('sha256')
  .update(Buffer.from(buf.toString('binary').replace(/\r\n/g, '\n'), 'binary')).digest('hex');

async function migrate(pool, { log = () => {} } = {}) {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY, filename TEXT NOT NULL, checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await pool.query('SELECT version, checksum FROM schema_migrations');
  const applied = new Map(rows.map((r) => [r.version, r.checksum]));

  const files = fs.readdirSync(path.join(DB_DIR, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const m = MIGRATION_RE.exec(file);
    if (!m) throw new Error(`Bad migration file name: ${file}`);
    const buf = fs.readFileSync(path.join(DB_DIR, 'migrations', file));
    const digest = checksum(buf);
    if (applied.has(m[1])) {
      if (applied.get(m[1]) !== digest) throw new Error(`${file} changed after it was applied`);
      continue;
    }
    await withTransaction(pool, async (client) => {
      await client.query(buf.toString('utf8'));
      await client.query('INSERT INTO schema_migrations (version, filename, checksum) VALUES ($1, $2, $3)',
        [m[1], file, digest]);
    });
    log(`applied ${file}`);
  }
}

/** DESTRUCTIVE: wipes every table and reloads the fictional demo data. */
async function seed(pool, file = 'demo_seed.sql') {
  await pool.query(fs.readFileSync(path.join(DB_DIR, 'seeds', file), 'utf8'));
}

module.exports = { migrate, seed, DB_DIR };
