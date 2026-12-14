const express = require('express');
const { requireAuth } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');
const { idempotent } = require('../../middlewares/idempotency');
const { awaitAdToken } = require('../../middlewares/awaitAdToken');
const { completionLimiter, rewardLimiter } = require('../../middlewares/rateLimit');
const {
  levelParamSchema,
  completeLevelSchema,
  doubleRewardSchema,
  unlockLevelSchema,
  unlockTierSchema,
} = require('./levels.validator');
const controller = require('./levels.controller');

const levelsRouter = express.Router();

// 8. POST /api/v1/levels/:levelNumber/start
levelsRouter.post(
  '/:levelNumber/start',
  requireAuth,
  completionLimiter,
  validate({ params: levelParamSchema }),
  controller.postStartLevel
);

// 9. POST /api/v1/levels/:levelNumber/complete
levelsRouter.post(
  '/:levelNumber/complete',
  requireAuth,
  completionLimiter,
  idempotent('level_complete'),
  validate({ params: levelParamSchema, body: completeLevelSchema }),
  controller.postCompleteLevel
);

// 10. POST /api/v1/levels/:levelNumber/double-reward
levelsRouter.post(
  '/:levelNumber/double-reward',
  requireAuth,
  rewardLimiter,
  idempotent('level_double_reward'),
  validate({ params: levelParamSchema, body: doubleRewardSchema }),
  awaitAdToken,
  controller.postDoubleReward
);

const unlocksRouter = express.Router();

// 11. POST /api/v1/unlocks/level
unlocksRouter.post(
  '/level',
  requireAuth,
  idempotent('unlock_level'),
  validate({ body: unlockLevelSchema }),
  awaitAdToken,
  controller.postUnlockLevel
);

// 12. POST /api/v1/unlocks/tier
unlocksRouter.post(
  '/tier',
  requireAuth,
  idempotent('unlock_tier'),
  validate({ body: unlockTierSchema }),
  awaitAdToken,
  controller.postUnlockTier
);

module.exports = {
  levelsRouter,
  unlocksRouter,
};
