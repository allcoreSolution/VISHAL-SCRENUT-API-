const express = require('express');
const { requireAuth } = require('../../middlewares/auth');
const { validate } = require('../../middlewares/validate');
const { idempotent } = require('../../middlewares/idempotency');
const { awaitAdToken } = require('../../middlewares/awaitAdToken');
const {
  useBoosterSchema,
  acquireBoosterSchema,
  reviveSchema,
  unlockThemeSchema,
} = require('./economy.validator');
const controller = require('./economy.controller');

const boostersRouter = express.Router();

// 13. POST /api/v1/boosters/use
boostersRouter.post(
  '/use',
  requireAuth,
  idempotent('booster_use'),
  validate({ body: useBoosterSchema }),
  controller.postUseBooster
);

// 14. POST /api/v1/boosters/acquire
boostersRouter.post(
  '/acquire',
  requireAuth,
  idempotent('booster_acquire'),
  validate({ body: acquireBoosterSchema }),
  awaitAdToken,
  controller.postAcquireBooster
);

const gameRouter = express.Router();

// 15. POST /api/v1/game/revive
gameRouter.post(
  '/revive',
  requireAuth,
  idempotent('game_revive'),
  validate({ body: reviveSchema }),
  awaitAdToken,
  controller.postRevive
);

const themesRouter = express.Router();

// 16. POST /api/v1/themes/unlock
themesRouter.post(
  '/unlock',
  requireAuth,
  idempotent('theme_unlock'),
  validate({ body: unlockThemeSchema }),
  awaitAdToken,
  controller.postUnlockTheme
);

module.exports = {
  boostersRouter,
  gameRouter,
  themesRouter,
};
