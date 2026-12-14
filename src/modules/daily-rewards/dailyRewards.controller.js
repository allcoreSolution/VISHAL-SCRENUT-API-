const { ok } = require('../../utils/response');
const dailyRewardsService = require('./dailyRewards.service');

async function getStatus(req, res) {
  const result = await dailyRewardsService.getDailyRewardsStatus(req.user._id);
  return ok(res, result, 200, 'Daily rewards status fetched');
}

async function postClaim(req, res) {
  const result = await dailyRewardsService.claimDailyReward(req.user._id);
  return ok(res, result, 200, 'Daily reward claimed');
}

module.exports = {
  getStatus,
  postClaim,
};
