require('dotenv').config();

const num = (value, fallback) => (value === undefined || value === '' ? fallback : Number(value));

const config = {
  env: process.env.NODE_ENV || 'development',
  port: num(process.env.PORT, 3000),
  databaseUrl:
    process.env.DATABASE_URL || 'postgres://inventory:inventory@localhost:5432/inventory',
  dbPoolMax: num(process.env.DB_POOL_MAX, 20),
  redisUrl: process.env.REDIS_URL || '', // empty => in-memory cache fallback
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
  bcryptRounds: num(process.env.BCRYPT_ROUNDS, process.env.NODE_ENV === 'test' ? 4 : 10),
  logLevel: process.env.LOG_LEVEL || 'info',
  rateLimitEnabled: process.env.RATE_LIMIT_ENABLED !== 'false',
  baseCurrency: 'INR',
  currencyApiUrl: process.env.CURRENCY_API_URL || 'https://api.frankfurter.dev/v1',
  payment: {
    url: process.env.PAYMENT_SERVICE_URL || 'http://localhost:4000',
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET || 'dev-webhook-secret',
    // where the payment service should send its result (must be reachable FROM the payment service)
    callbackUrl:
      process.env.PAYMENT_CALLBACK_URL || 'http://localhost:3000/webhooks/payments',
  },
  smtp: {
    host: process.env.SMTP_HOST || '', // empty => emails disabled
    port: num(process.env.SMTP_PORT, 1025),
    from: process.env.MAIL_FROM || 'inventory@example.local',
    alertTo: process.env.ALERT_EMAIL || 'alerts@example.local',
  },
  discordWebhookUrl: process.env.DISCORD_WEBHOOK_URL || '',
};

if (config.env === 'production' && config.jwtSecret === 'dev-secret-change-me') {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = config;
