const { ok } = require('../../utils/response');
const economyService = require('./economy.service');

async function postUseBooster(req, res) {
  const result = await economyService.useBooster(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Booster consumed');
}

async function postAcquireBooster(req, res) {
  const result = await economyService.acquireBooster(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Booster acquired');
}

async function postRevive(req, res) {
  const result = await economyService.reviveGame(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Player revived');
}

async function postUnlockTheme(req, res) {
  const result = await economyService.unlockTheme(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Theme unlocked');
}

module.exports = {
  postUseBooster,
  postAcquireBooster,
  postRevive,
  postUnlockTheme,
};
