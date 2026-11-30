// Runs once before all tests: make sure the test database has the latest schema.
module.exports = async () => {
  require('./setupEnv');
  const { migrate } = require('../src/utils/migrate');
  const { pool } = require('../src/db');
  await migrate();
  await pool.end();
};
