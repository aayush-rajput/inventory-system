const { Pool, types } = require('pg');
const config = require('./config');

// Postgres returns BIGINT (COUNT, SUM) as strings by default. Our numbers are small, so parse them.
types.setTypeParser(20, (value) => parseInt(value, 10));

const pool = new Pool({ connectionString: config.databaseUrl, max: config.dbPoolMax });

const query = (text, params) => pool.query(text, params);

/**
 * Run `fn(client)` inside one database transaction.
 * Everything commits together, or (on any thrown error) everything rolls back.
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure, surface the original error
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, withTransaction };
