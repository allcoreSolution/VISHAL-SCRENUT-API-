const env = require('../config/env');
const { AdRewardToken } = require('../models');

const POLL_INTERVAL_MS = 400;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * AdMob's server-to-server SSV callback can arrive a moment AFTER the client's ad finished.
 * This middleware gives the callback a short window to land (outside any DB transaction, so
 * the later snapshot read sees it) instead of failing the player's request immediately.
 */
async function awaitAdToken(req, _res, next) {
  const token = req.validatedBody && req.validatedBody.adRewardToken;
  if (!token || env.AD_TOKEN_WAIT_MS <= 0) return next();
  if (env.ALLOW_MOCK_AD_TOKENS && token.startsWith('mock_ad_')) return next();

  const deadline = Date.now() + env.AD_TOKEN_WAIT_MS;
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    if (await AdRewardToken.exists({ transactionId: token })) break;
    // eslint-disable-next-line no-await-in-loop
    await sleep(POLL_INTERVAL_MS);
  }
  return next();
}

module.exports = { awaitAdToken };
