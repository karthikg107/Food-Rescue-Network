'use strict';

const { Pool, types } = require('pg');

// Return BIGINT and COUNT/SUM results as JS numbers (the contract sends IDs as
// JSON numbers). Demo-scale values stay far below 2^53.
types.setTypeParser(20, (v) => Number(v));   // int8
types.setTypeParser(1700, (v) => Number(v)); // numeric

function createPool(dbConfig) {
  // Store and compare everything in UTC (set at connection startup).
  return new Pool({ ...dbConfig, options: '-c TimeZone=UTC' });
}

/** Run fn(client) inside a transaction; commits on success, rolls back on throw. */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
