const express = require('express');
const { requireAuth, requireAdmin } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');
const { adminLimiter } = require('../../middlewares/rateLimit');
const {
  leaderboardQuerySchema,
  analyticsBatchSchema,
  adminGrantSchema,
  adminUpdateShopItemSchema,
  adminUpdateConfigSchema,
  adminLevelMetricsQuerySchema,
} = require('./engagementAdmin.validator');
const controller = require('./engagementAdmin.controller');

const leaderboardRouter = express.Router();

// 24. GET /api/v1/leaderboard
leaderboardRouter.get('/', validate({ query: leaderboardQuerySchema }), controller.getLeaderboard);

const analyticsRouter = express.Router();

// 25. POST /api/v1/analytics/events
analyticsRouter.post(
  '/events',
  requireAuth,
  validate({ body: analyticsBatchSchema }),
  controller.postAnalyticsEvents
);

const adminRouter = express.Router();
adminRouter.use(requireAdmin, adminLimiter);

// 26. Protected Admin APIs (/api/v1/admin/...)
adminRouter.get('/players/:identifier', controller.getAdminPlayer);
adminRouter.post(
  '/players/:userId/grant',
  validate({ body: adminGrantSchema }),
  controller.postAdminGrant
);
adminRouter.get('/shop/catalog', controller.getAdminShopCatalog);
adminRouter.patch(
  '/shop/catalog/:productId',
  validate({ body: adminUpdateShopItemSchema }),
  controller.patchAdminShopItem
);
adminRouter.put(
  '/config/:key',
  validate({ body: adminUpdateConfigSchema }),
  controller.putAdminRemoteConfig
);
adminRouter.get(
  '/analytics/levels',
  validate({ query: adminLevelMetricsQuerySchema }),
  controller.getAdminLevelMetrics
);

module.exports = {
  leaderboardRouter,
  analyticsRouter,
  adminRouter,
};
