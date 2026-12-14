const express = require('express');
const { requireAuth } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');
const { idempotent } = require('../../middlewares/idempotency');
const { syncLimiter } = require('../../middlewares/rateLimit');
const { syncPlayerSchema, preferencesSchema } = require('./player.validator');
const controller = require('./player.controller');

const router = express.Router();

// 5. GET /api/v1/player/state
router.get('/state', requireAuth, controller.getState);

// 6. PUT /api/v1/player/sync
router.put(
  '/sync',
  requireAuth,
  syncLimiter,
  idempotent('player_sync'),
  validate({ body: syncPlayerSchema }),
  controller.putSync
);

// 7. PATCH /api/v1/player/preferences
router.patch(
  '/preferences',
  requireAuth,
  validate({ body: preferencesSchema }),
  controller.patchPreferences
);

module.exports = router;
