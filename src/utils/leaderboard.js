const { getRedis } = require('../config/redis');
const { getIsoWeekKey } = require('./time');

const GLOBAL_LB_KEY = 'osn:lb:global';

function getWeeklyLbKey(weekKey = getIsoWeekKey()) {
  return `osn:lb:weekly:${weekKey}`;
}

// Composite score: totalStars * 1000 + highestLevel so ties break by highestLevel
function computeGlobalScore(totalStars, highestLevel) {
  return totalStars * 1000 + Math.min(highestLevel, 999);
}

async function syncPlayerLeaderboard(
  userId,
  { totalStars, highestLevel, weeklyStars, weeklyPeriodKey, leaderboardBanned }
) {
  if (leaderboardBanned) return;
  try {
    const redis = getRedis();
    await redis.zadd(GLOBAL_LB_KEY, computeGlobalScore(totalStars, highestLevel), userId);
    const currentWeek = getIsoWeekKey();
    if (weeklyPeriodKey === currentWeek && weeklyStars > 0) {
      await redis.zadd(getWeeklyLbKey(currentWeek), weeklyStars, userId);
    }
  } catch (_) {
    // Non-fatal; MongoDB remains the source of truth
  }
}

async function removePlayerFromLeaderboards(userId) {
  try {
    const redis = getRedis();
    await redis.zrem(GLOBAL_LB_KEY, userId);
    await redis.zrem(getWeeklyLbKey(), userId);
  } catch (_) {
    // Non-fatal
  }
}

module.exports = {
  GLOBAL_LB_KEY,
  getWeeklyLbKey,
  computeGlobalScore,
  syncPlayerLeaderboard,
  removePlayerFromLeaderboards,
};
