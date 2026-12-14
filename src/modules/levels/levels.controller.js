const { ok } = require('../../utils/response');
const levelsService = require('./levels.service');

async function postStartLevel(req, res) {
  const result = await levelsService.startLevel(req.user._id, req.validatedParams.levelNumber);
  return ok(res, result, 201, 'Level session started');
}

async function postCompleteLevel(req, res) {
  const result = await levelsService.completeLevel(
    req.user._id,
    req.validatedParams.levelNumber,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Level completed');
}

async function postDoubleReward(req, res) {
  const result = await levelsService.claimDoubleReward(
    req.user._id,
    req.validatedParams.levelNumber,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Double reward credited');
}

async function postUnlockLevel(req, res) {
  const result = await levelsService.unlockLevel(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Level unlocked');
}

async function postUnlockTier(req, res) {
  const result = await levelsService.unlockTier(
    req.user._id,
    req.validatedBody,
    req.idempotencyKey
  );
  return ok(res, result, 200, 'Tier unlocked');
}

module.exports = {
  postStartLevel,
  postCompleteLevel,
  postDoubleReward,
  postUnlockLevel,
  postUnlockTier,
};
