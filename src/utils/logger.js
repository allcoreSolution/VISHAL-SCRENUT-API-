const pino = require('pino');
const env = require('../config/env');

const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'onscrewnuts-backend', env: env.NODE_ENV },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers["x-admin-api-key"]',
      'req.headers.cookie',
      '*.refreshToken',
      '*.accessToken',
      '*.deviceSecret',
      '*.idToken',
      '*.purchaseToken',
    ],
    censor: '[redacted]',
  },
});

module.exports = logger;
