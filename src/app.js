const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const crypto = require('crypto');
const pinoHttp = require('pino-http');

const env = require('./config/env');
const { getDbStatus, pingDb } = require('./config/db');
const logger = require('./utils/logger');
const { isRedisConnected } = require('./config/redis');
const { globalLimiter } = require('./middlewares/rateLimit');
const { sanitizeInput } = require('./middlewares/sanitize');
const { notFoundHandler, errorHandler } = require('./middlewares/errorHandler');
const { ok } = require('./utils/response');

const { authRouter, accountRouter } = require('./modules/auth/auth.routes');
const playerRouter = require('./modules/player/player.routes');
const { levelsRouter, unlocksRouter } = require('./modules/levels/levels.routes');
const { boostersRouter, gameRouter, themesRouter } = require('./modules/economy/economy.routes');
const dailyRewardsRouter = require('./modules/daily-rewards/dailyRewards.routes');
const { shopRouter, iapRouter } = require('./modules/shop-iap/shopIap.routes');
const { adsRouter, configRouter } = require('./modules/ads-config/adsConfig.routes');
const {
  leaderboardRouter,
  analyticsRouter,
  adminRouter,
} = require('./modules/engagement-admin/engagementAdmin.routes');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(helmet());

  // Mobile clients do not use CORS. Empty CORS_ORIGIN => no browser origin is allowed.
  let corsOrigin = false;
  if (env.CORS_ORIGIN === '*') corsOrigin = true;
  else if (env.CORS_ORIGIN) corsOrigin = env.CORS_ORIGIN.split(',').map((o) => o.trim());
  app.use(cors({ origin: corsOrigin, credentials: true }));

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = req.headers['x-request-id'] || crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url.startsWith('/health') },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    })
  );

  app.use(express.json({ limit: '512kb' }));
  app.use(sanitizeInput);
  app.use(globalLimiter);

  // Liveness: process is up. Readiness: dependencies are reachable (used by load balancers).
  app.get('/health/live', (_req, res) => res.status(200).json({ success: true, message: 'alive', data: {} }));
  app.get('/health/ready', async (_req, res) => {
    const dbOk = await pingDb();
    const redisOk = env.REDIS_URL ? isRedisConnected() : true;
    const ready = dbOk && redisOk;
    return res.status(ready ? 200 : 503).json({
      success: ready,
      message: ready ? 'ready' : 'not ready',
      data: { database: dbOk, redis: redisOk },
      errors: ready ? [] : [{ code: 'NOT_READY' }],
    });
  });

  // Health & Readiness endpoint
  app.get('/health', (_req, res) => {
    const db = getDbStatus();
    return ok(
      res,
      {
        service: 'onscrewnuts-backend',
        status: db.connected ? 'ok' : 'degraded',
        environment: env.NODE_ENV,
        database: db,
        redisConnected: isRedisConnected(),
        serverTimeUtc: new Date().toISOString(),
      },
      200,
      'Health check passed'
    );
  });

  // API v1 Routes (All 8 Modules — 26 Endpoints)
  const v1 = express.Router();

  // Module 1: Auth & Account Management
  v1.use('/auth', authRouter);
  v1.use('/account', accountRouter);

  // Module 2: Player Profile & Cloud Save Sync
  v1.use('/player', playerRouter);

  // Module 3: 500-Level Progression, Stars & Unlocks
  v1.use('/levels', levelsRouter);
  v1.use('/unlocks', unlocksRouter);

  // Module 4: Wallet, Boosters, Revive & Themes Economy
  v1.use('/boosters', boostersRouter);
  v1.use('/game', gameRouter);
  v1.use('/themes', themesRouter);

  // Module 5: Daily Rewards (Server UTC Anti-Cheat)
  v1.use('/daily-rewards', dailyRewardsRouter);

  // Module 6: Shop Catalog & Google Play IAP Billing
  v1.use('/shop', shopRouter);
  v1.use('/iap', iapRouter);

  // Module 7: Rewarded Ads SSV & Remote Config
  v1.use('/ads', adsRouter);
  v1.use('/config', configRouter);

  // Module 8: Leaderboards, Analytics & Protected Admin APIs
  v1.use('/leaderboard', leaderboardRouter);
  v1.use('/analytics', analyticsRouter);
  v1.use('/admin', adminRouter);

  app.use('/api/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
