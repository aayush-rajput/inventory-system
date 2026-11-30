const pino = require('pino');
const config = require('./config');

const logger = pino({
  level: config.env === 'test' ? 'silent' : config.logLevel,
  redact: ['req.headers.authorization', 'req.headers.cookie'],
});

module.exports = logger;
