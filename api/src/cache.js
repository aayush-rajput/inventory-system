const Redis = require('ioredis');
const config = require('./config');
const logger = require('./logger');

/**
 * Tiny cache with two backends:
 *   REDIS_URL set   -> Redis (shared between API instances)
 *   REDIS_URL empty -> in-memory Map (fine for dev/tests)
 * The cache is an optimisation only: if Redis is down we just skip it and hit the database.
 */
let redis = null;
if (config.redisUrl) {
  redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on('error', (err) => logger.warn({ err: err.message }, 'redis error (cache disabled)'));
}
const memory = new Map();

async function get(key) {
  if (redis) {
    try {
      const raw = await redis.get(key);
      return raw === null ? null : JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    memory.delete(key);
    return null;
  }
  return entry.value;
}

async function set(key, value, ttlSeconds) {
  if (redis) {
    try {
      await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch {
      // ignore cache write failures
    }
    return;
  }
  memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

async function delByPrefix(prefix) {
  if (redis) {
    try {
      for await (const keys of redis.scanStream({ match: `${prefix}*`, count: 100 })) {
        if (keys.length) await redis.del(keys);
      }
    } catch {
      // ignore
    }
    return;
  }
  for (const key of memory.keys()) if (key.startsWith(prefix)) memory.delete(key);
}

/** Return the cached value, or compute it with fn(), cache it, and return it. */
async function remember(key, ttlSeconds, fn) {
  const hit = await get(key);
  if (hit !== null) return hit;
  const value = await fn();
  await set(key, value, ttlSeconds);
  return value;
}

async function close() {
  if (redis) await redis.quit().catch(() => {});
}

module.exports = { get, set, delByPrefix, remember, close };
