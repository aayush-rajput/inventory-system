// Runs before each test file: point the app at the TEST database and switch off noisy features.
process.env.NODE_ENV = 'test';
// Never reuse DATABASE_URL here: tests TRUNCATE tables, so they must only ever touch a test DB.
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://inventory:inventory@localhost:5432/inventory_test';
process.env.RATE_LIMIT_ENABLED = 'false';
process.env.REDIS_URL = '';
process.env.SMTP_HOST = '';
process.env.DISCORD_WEBHOOK_URL = '';
process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret';
