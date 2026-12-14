const { runInTransaction } = require('../../config/db');
const { DAILY_REWARD_TABLE } = require('../../config/economy');
const { DailyReward, RemoteConfig } = require('../../models');
const {
  getUtcDateString,
  getYesterdayUtcDateString,
  getSecondsUntilNextUtcMidnight,
} = require('../../utils/time');
const { applyWalletDelta } = require('../../utils/wallet');
const { ConflictError } = require('../../utils/errors');

async function getRewardTable(session = null) {
  const opts = session ? { session } : {};
  const configRow = await RemoteConfig.findOne({ key: 'dailyRewardTable' }, null, opts).lean();
  if (configRow && Array.isArray(configRow.value) && configRow.value.length === 7) {
    return configRow.value;
  }
  return DAILY_REWARD_TABLE;
}

function buildStatus(log, rewardTable, now = new Date()) {
  const todayUtc = getUtcDateString(now);
  const yesterdayUtc = getYesterdayUtcDateString(now);
  const lastClaim = log ? log.lastClaimDateUtc : null;
  const streakDay = log ? log.streakDay : 0;

  const claimedToday = lastClaim === todayUtc;
  let currentDay = 1;
  let streak = 0;

  if (claimedToday) {
    currentDay = streakDay || 1;
    streak = streakDay || 1;
  } else if (lastClaim === yesterdayUtc) {
    streak = streakDay;
    currentDay = streakDay >= 7 ? 1 : streakDay + 1;
  } else {
    streak = 0;
    currentDay = 1;
  }

  const nextResetInSeconds = getSecondsUntilNextUtcMidnight(now);
  const nextResetUtc = new Date(now.getTime() + nextResetInSeconds * 1000).toISOString();

  return {
    canClaim: !claimedToday,
    currentDay,
    streak,
    lastClaimDateUtc: lastClaim,
    todayUtc,
    nextResetInSeconds,
    nextResetUtc,
    todayReward: rewardTable[currentDay - 1],
    rewardTable,
  };
}

async function getDailyRewardsStatus(userId) {
  const [log, rewardTable] = await Promise.all([
    DailyReward.findOne({ userId }).lean(),
    getRewardTable(),
  ]);
  return buildStatus(log, rewardTable);
}

async function claimDailyReward(userId) {
  const now = new Date();
  const todayUtc = getUtcDateString(now);
  const yesterdayUtc = getYesterdayUtcDateString(now);

  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const rewardTable = await getRewardTable(session);
    const existingLog = await DailyReward.findOne({ userId }, null, opts);

    if (existingLog && existingLog.lastClaimDateUtc === todayUtc) {
      throw new ConflictError(
        'Daily reward has already been claimed today (UTC)',
        'DAILY_REWARD_ALREADY_CLAIMED',
        {
          lastClaimDateUtc: todayUtc,
          nextResetInSeconds: getSecondsUntilNextUtcMidnight(now),
        }
      );
    }

    let nextDay = 1;
    if (existingLog && existingLog.lastClaimDateUtc === yesterdayUtc) {
      nextDay = existingLog.streakDay >= 7 ? 1 : existingLog.streakDay + 1;
    }

    const reward = rewardTable[nextDay - 1] || DAILY_REWARD_TABLE[nextDay - 1];

    const updatedLog = await DailyReward.findOneAndUpdate(
      { userId },
      {
        $set: {
          streakDay: nextDay,
          lastClaimDateUtc: todayUtc,
        },
        $inc: { totalClaims: 1 },
      },
      { upsert: true, returnDocument: 'after', ...opts }
    );

    const { wallet, transaction } = await applyWalletDelta(session, {
      userId,
      coinDelta: reward.coins || 0,
      drillDelta: reward.drills || 0,
      hammerDelta: reward.hammers || 0,
      broomDelta: reward.brooms || 0,
      source: 'daily_reward',
      idempotencyKey: `daily_reward:${String(userId)}:${todayUtc}`,
      metadata: {
        day: nextDay,
        dateUtc: todayUtc,
        reward,
      },
    });

    return {
      claimed: true,
      day: nextDay,
      streak: updatedLog.streakDay,
      dateUtc: todayUtc,
      reward,
      transactionId: String(transaction._id),
      nextResetInSeconds: getSecondsUntilNextUtcMidnight(now),
      wallet: {
        coins: wallet.coins,
        drills: wallet.drills,
        hammers: wallet.hammers,
        brooms: wallet.brooms,
      },
    };
  });
}

module.exports = {
  getDailyRewardsStatus,
  claimDailyReward,
};
