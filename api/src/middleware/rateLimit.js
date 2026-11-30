const rateLimit = require('express-rate-limit');
const config = require('../config');
const { AppError } = require('../utils/errors');

const make = (limit) =>
  rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => !config.rateLimitEnabled,
    handler: (_req, _res, next) =>
      next(new AppError(429, 'RATE_LIMITED', 'Too many requests, please slow down')),
  });

// Counters live in memory per process. For several API instances, use a Redis store.
const globalLimiter = make(300);
const authLimiter = make(10); // login/register: slows down password guessing

module.exports = { globalLimiter, authLimiter };
