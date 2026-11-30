const config = require('./config');
const logger = require('./logger');
const { pool } = require('./db');
const cache = require('./cache');
const { createApp } = require('./app');

const app = createApp();
const server = app.listen(config.port, () => {
  logger.info(`API listening on :${config.port}  (docs: http://localhost:${config.port}/docs)`);
});

// Graceful shutdown: stop accepting requests, finish in-flight ones, close connections.
async function shutdown(signal) {
  logger.info({ signal }, 'shutting down');
  server.close(async () => {
    await pool.end().catch(() => {});
    await cache.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
