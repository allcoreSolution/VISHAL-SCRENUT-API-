const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const env = require('../config/env');
const { getRealRedisClient } = require('../config/redis');

function buildLimiter({ name, windowMs, max, code, message, perUser, enforceInTest }) {
  const options = {
    windowMs,
    limit: env.NODE_ENV === 'test' && !enforceInTest ? 100000 : max,
    standardHeaders: true,
    legacyHeaders: false,
    // If the shared store is unreachable we fail open instead of taking the API down.
    passOnStoreError: true,
    // Limiters are created lazily on first request (so the shared Redis store exists).
    validate: { creationStack: false },
    handler: (_req, res) => {
      res.status(429).json({
        success: false,
        message,
        errors: [{ code }],
      });
    },
  };

  if (perUser) {
    options.keyGenerator = (req) => (req.user ? `u:${req.user.id}` : ipKeyGenerator(req.ip));
  }

  const redis = getRealRedisClient();
  if (redis) {
    options.store = new RedisStore({
      prefix: `osn:rl:${name}:`,
      sendCommand: (...args) => redis.call(...args),
    });
  }
  return rateLimit(options);
}

/**
 * Limiters are built lazily on first request so that the shared Redis store (initialised
 * during server start-up) is available. Without Redis (dev/test) the memory store is used.
 */
function createRateLimiter({
  name = 'custom',
  windowMs,
  max,
  code = 'RATE_LIMITED',
  message = 'Too many requests',
  perUser = false,
  enforceInTest = false,
}) {
  let limiter = null;
  return (req, res, next) => {
    if (!limiter) {
      limiter = buildLimiter({ name, windowMs, max, code, message, perUser, enforceInTest });
    }
    return limiter(req, res, next);
  };
}

const globalLimiter = createRateLimiter({
  name: 'global',
  windowMs: 60 * 1000,
  max: 180,
  message: 'Too many requests from this IP, please retry shortly.',
});

const authLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 15 * 60 * 1000,
  max: 40,
  code: 'AUTH_RATE_LIMITED',
  message: 'Too many authentication attempts, please wait and retry.',
});

const iapLimiter = createRateLimiter({
  name: 'iap',
  windowMs: 60 * 1000,
  max: 20,
  code: 'IAP_RATE_LIMITED',
  message: 'Too many purchase verification requests.',
  perUser: true,
});

const adminLimiter = createRateLimiter({
  name: 'admin',
  windowMs: 60 * 1000,
  max: 120,
  code: 'ADMIN_RATE_LIMITED',
  message: 'Too many admin API requests.',
});

const ssvLimiter = createRateLimiter({
  name: 'ssv',
  windowMs: 60 * 1000,
  max: 1200,
  code: 'SSV_RATE_LIMITED',
  message: 'Too many SSV callbacks.',
});

const completionLimiter = createRateLimiter({
  name: 'completion',
  windowMs: 60 * 1000,
  max: 20,
  code: 'COMPLETION_RATE_LIMITED',
  message: 'Too many level completions, slow down.',
  perUser: true,
});

const syncLimiter = createRateLimiter({
  name: 'sync',
  windowMs: 60 * 1000,
  max: 20,
  code: 'SYNC_RATE_LIMITED',
  message: 'Too many sync requests.',
  perUser: true,
});

const rewardLimiter = createRateLimiter({
  name: 'reward',
  windowMs: 60 * 1000,
  max: 30,
  code: 'REWARD_RATE_LIMITED',
  message: 'Too many reward requests.',
  perUser: true,
});

module.exports = {
  createRateLimiter,
  globalLimiter,
  authLimiter,
  iapLimiter,
  adminLimiter,
  ssvLimiter,
  completionLimiter,
  syncLimiter,
  rewardLimiter,
};
