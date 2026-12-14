const express = require('express');
const { requireAuth } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');
const { iapLimiter } = require('../../middlewares/rateLimit');
const { verifyGoogleIapSchema, restoreIapSchema } = require('./shopIap.validator');
const controller = require('./shopIap.controller');

const shopRouter = express.Router();

// 19. GET /api/v1/shop/catalog
shopRouter.get('/catalog', controller.getCatalog);

const iapRouter = express.Router();

// 20. POST /api/v1/iap/verify-google
iapRouter.post(
  '/verify-google',
  requireAuth,
  iapLimiter,
  validate({ body: verifyGoogleIapSchema }),
  controller.postVerifyGoogle
);

// 21. POST /api/v1/iap/restore
iapRouter.post(
  '/restore',
  requireAuth,
  iapLimiter,
  validate({ body: restoreIapSchema }),
  controller.postRestore
);

// Google Play Real-Time Developer Notifications (Pub/Sub push; OIDC-authenticated, no player auth)
iapRouter.post('/rtdn', controller.postRtdn);

module.exports = {
  shopRouter,
  iapRouter,
};
