const { runInTransaction } = require('../../config/db');
const env = require('../../config/env');
const {
  MAX_LEVEL,
  COSTS,
  TIERS,
  TIER_MAP,
  ANTI_CHEAT,
  getTierForLevel,
  calculateLevelWinCoins,
} = require('../../config/economy');
const {
  PlayerProgress,
  PlayerLevelStar,
  PlayerUnlock,
  PlayerWallet,
  LevelSession,
} = require('../../models');
const { applyWalletDelta } = require('../../utils/wallet');
const { verifyAndConsumeAdRewardToken } = require('../../utils/adReward');
const { getIsoWeekKey } = require('../../utils/time');
const { syncPlayerLeaderboard, removePlayerFromLeaderboards } = require('../../utils/leaderboard');
const logger = require('../../utils/logger');
const {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../../utils/errors');

// Rejections that indicate a tampered/scripted client and count towards a strike.
const CHEAT_CODES = new Set(['COMPLETION_TOO_FAST', 'DURATION_MISMATCH', 'EVENT_DURATION_IMPLAUSIBLE']);

function isLevelAccessible(levelNumber, progress, unlocks) {
  if (levelNumber <= progress.highestLevel) return true;
  if (unlocks.unlockedLevels.includes(levelNumber)) return true;
  const tier = getTierForLevel(levelNumber);
  if (unlocks.unlockedTiers.includes(tier.id) && levelNumber === tier.startLevel) return true;
  return false;
}

function serializeWallet(wallet) {
  return { coins: wallet.coins, drills: wallet.drills, hammers: wallet.hammers, brooms: wallet.brooms };
}

async function recordStrike(userId, reason) {
  try {
    const updated = await PlayerProgress.findOneAndUpdate(
      { userId },
      { $inc: { cheatStrikes: 1 }, $set: { lastCheatReason: reason, lastCheatAt: new Date() } },
      { returnDocument: 'after' }
    );
    logger.warn({ userId: String(userId), reason, strikes: updated && updated.cheatStrikes }, 'Anti-cheat strike');
    if (updated && updated.cheatStrikes >= env.ANTI_CHEAT_STRIKE_LIMIT && !updated.leaderboardBanned) {
      await PlayerProgress.updateOne({ userId }, { $set: { leaderboardBanned: true } });
      await removePlayerFromLeaderboards(String(userId));
      logger.warn({ userId: String(userId) }, 'Player removed from leaderboards (strike limit reached)');
    }
  } catch (err) {
    logger.error({ err }, 'Failed to record anti-cheat strike');
  }
}

async function startLevel(userId, levelNumber) {
  const [progress, unlocks] = await Promise.all([
    PlayerProgress.findOne({ userId }).lean(),
    PlayerUnlock.findOne({ userId }).lean(),
  ]);

  if (!progress || !unlocks) {
    throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
  }

  if (!isLevelAccessible(levelNumber, progress, unlocks)) {
    throw new ForbiddenError(
      `Level ${levelNumber} is locked. Unlock it or reach it first.`,
      'LEVEL_LOCKED'
    );
  }

  const now = new Date();
  // Only one live session per player: starting a level abandons any earlier unfinished one.
  await LevelSession.updateMany(
    { userId, completedAt: null, abandonedAt: null },
    { $set: { abandonedAt: now } }
  );

  const session = await LevelSession.create({ userId, levelNumber, startedAt: now });
  await PlayerProgress.updateOne({ userId }, { $set: { currentLevel: levelNumber } });

  return {
    sessionId: String(session._id),
    levelNumber: session.levelNumber,
    tierId: getTierForLevel(levelNumber).id,
    startedAt: session.startedAt,
  };
}

/**
 * Shared, server-authoritative completion logic used by BOTH the online /complete endpoint and
 * replayed offline events from /player/sync. All reward maths happens here, never on the client.
 */
async function applyCompletion({
  session,
  userId,
  levelNumber,
  levelSession,
  progress,
  unlocks,
  payload,
  serverDurationSec,
  ledgerKey,
}) {
  const opts = session ? { session } : {};
  const now = new Date();

  const existingStar = await PlayerLevelStar.findOne({ userId, levelNumber }, null, opts);
  const isFirstCompletion = !existingStar;

  if (isFirstCompletion) {
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const recentFirsts = await LevelSession.countDocuments(
      { userId, isFirstCompletion: true, completedAt: { $gte: since } },
      opts
    );
    if (recentFirsts >= ANTI_CHEAT.maxNewLevelsPerDay) {
      throw new AppError(
        429,
        'DAILY_PROGRESS_CAP',
        'Daily new-level progress cap reached. Try again later.',
        { retryable: true, cap: ANTI_CHEAT.maxNewLevelsPerDay }
      );
    }
  }

  const prevStars = existingStar ? existingStar.stars : 0;
  const nextStars = Math.max(prevStars, payload.stars);
  const starDelta = Math.max(0, nextStars - prevStars);

  const bestWaitingUsed = existingStar
    ? existingStar.bestWaitingUsed > 0 && payload.peakWaitingUsed > 0
      ? Math.min(existingStar.bestWaitingUsed, payload.peakWaitingUsed)
      : Math.max(existingStar.bestWaitingUsed, payload.peakWaitingUsed)
    : payload.peakWaitingUsed;

  if (isFirstCompletion) {
    await PlayerLevelStar.create(
      [{ userId, levelNumber, stars: payload.stars, bestWaitingUsed }],
      opts
    );
  } else {
    existingStar.stars = nextStars;
    existingStar.bestWaitingUsed = bestWaitingUsed;
    await existingStar.save(opts);
  }

  // Replays never farm coins: they only pay for stars that were not earned before.
  const baseCoins = isFirstCompletion
    ? calculateLevelWinCoins(levelNumber, payload.stars, true)
    : starDelta * ANTI_CHEAT.replayCoinsPerStar;
  const tier = getTierForLevel(levelNumber);

  let tierBonus = null;
  let bonusCoins = 0;
  let bonusHammers = 0;
  const unlockedTiersSet = new Set(unlocks.unlockedTiers);
  const unlockedLevelsSet = new Set(unlocks.unlockedLevels);

  const nextLevel = Math.min(MAX_LEVEL, levelNumber + 1);
  unlockedLevelsSet.add(levelNumber);
  if (levelNumber < MAX_LEVEL) unlockedLevelsSet.add(nextLevel);

  if (isFirstCompletion && levelNumber === tier.endLevel) {
    bonusCoins = tier.completionBonus.coins;
    bonusHammers = tier.completionBonus.hammers;
    tierBonus = { tierId: tier.id, tierName: tier.name, coins: bonusCoins, hammers: bonusHammers };
    const nextTier = TIERS[tier.index + 1];
    if (nextTier) unlockedTiersSet.add(nextTier.id);
  }

  const nextLevelTier = getTierForLevel(nextLevel);
  if (nextLevel >= nextLevelTier.startLevel && levelNumber >= nextLevelTier.startLevel - 1) {
    unlockedTiersSet.add(nextLevelTier.id);
  }

  unlocks.unlockedLevels = Array.from(unlockedLevelsSet).sort((a, b) => a - b);
  unlocks.unlockedTiers = Array.from(unlockedTiersSet);
  await unlocks.save(opts);

  const currentWeek = getIsoWeekKey();
  progress.weeklyStars =
    progress.weeklyPeriodKey === currentWeek ? progress.weeklyStars + starDelta : starDelta;
  progress.weeklyPeriodKey = currentWeek;
  progress.currentLevel = nextLevel;
  progress.highestLevel = Math.max(progress.highestLevel, nextLevel);
  if (isFirstCompletion) progress.levelsWon += 1;
  progress.totalStars += starDelta;
  progress.syncVersion += 1;
  await progress.save(opts);

  const totalCoins = baseCoins + bonusCoins;
  let wallet;
  if (totalCoins > 0 || bonusHammers > 0) {
    ({ wallet } = await applyWalletDelta(session, {
      userId,
      coinDelta: totalCoins,
      hammerDelta: bonusHammers,
      source: levelSession.source === 'offline' ? 'level_complete_offline' : 'level_complete',
      idempotencyKey: ledgerKey,
      metadata: {
        levelNumber,
        sessionId: String(levelSession._id),
        stars: payload.stars,
        isFirstCompletion,
        baseCoins,
        tierBonus,
      },
    }));
  } else {
    wallet = await PlayerWallet.findOne({ userId }, null, opts);
  }

  levelSession.completedAt = now;
  levelSession.starsEarned = payload.stars;
  levelSession.baseCoinsAwarded = baseCoins;
  levelSession.usedBooster = payload.usedBooster;
  levelSession.peakWaitingUsed = payload.peakWaitingUsed;
  levelSession.durationSec = serverDurationSec;
  levelSession.clientDurationSec = payload.durationSec;
  levelSession.isFirstCompletion = isFirstCompletion;
  await levelSession.save(opts);

  return {
    sessionId: String(levelSession._id),
    levelNumber,
    isFirstCompletion,
    starsEarned: payload.stars,
    bestStars: nextStars,
    rewards: {
      baseCoins,
      bonusCoins,
      bonusHammers,
      totalCoinsCredited: totalCoins,
      canDoubleReward: baseCoins > 0,
    },
    tierBonus,
    progress: {
      currentLevel: progress.currentLevel,
      highestLevel: progress.highestLevel,
      levelsWon: progress.levelsWon,
      totalStars: progress.totalStars,
      syncVersion: progress.syncVersion,
    },
    wallet: serializeWallet(wallet),
    _lbProgress: progress.toObject(),
  };
}

async function completeLevel(userId, levelNumber, payload, reqIdempotencyKey) {
  let result;
  try {
    result = await runInTransaction(async (session) => {
      const opts = session ? { session } : {};
      const progress = await PlayerProgress.findOne({ userId }, null, opts);
      const unlocks = await PlayerUnlock.findOne({ userId }, null, opts);

      if (!progress || !unlocks) {
        throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
      }
      if (!isLevelAccessible(levelNumber, progress, unlocks)) {
        throw new ForbiddenError(`Level ${levelNumber} is locked`, 'LEVEL_LOCKED');
      }
      if (!payload.sessionId) {
        throw new BadRequestError('sessionId from POST /levels/:n/start is required', 'SESSION_REQUIRED');
      }

      const levelSession = await LevelSession.findById(payload.sessionId, null, opts);
      if (
        !levelSession ||
        String(levelSession.userId) !== String(userId) ||
        levelSession.levelNumber !== levelNumber
      ) {
        throw new BadRequestError('Invalid level session', 'INVALID_SESSION');
      }
      if (levelSession.completedAt) {
        throw new ConflictError('Level session already completed', 'SESSION_ALREADY_COMPLETED');
      }
      if (levelSession.abandonedAt) {
        throw new BadRequestError('Level session was abandoned (a newer level was started)', 'SESSION_ABANDONED');
      }

      const elapsedSec = (Date.now() - new Date(levelSession.startedAt).getTime()) / 1000;
      if (elapsedSec > ANTI_CHEAT.maxSessionAgeSec) {
        throw new BadRequestError('Level session expired', 'SESSION_EXPIRED');
      }
      if (elapsedSec < ANTI_CHEAT.minDurationSec(levelNumber)) {
        throw new BadRequestError('Level completed implausibly fast', 'COMPLETION_TOO_FAST');
      }
      if (payload.durationSec > elapsedSec + ANTI_CHEAT.durationToleranceSec) {
        throw new BadRequestError('Reported duration exceeds elapsed session time', 'DURATION_MISMATCH');
      }

      const ledgerKey =
        reqIdempotencyKey ||
        payload.idempotencyKey ||
        `level_complete:${String(userId)}:${String(levelSession._id)}`;

      return applyCompletion({
        session,
        userId,
        levelNumber,
        levelSession,
        progress,
        unlocks,
        payload,
        serverDurationSec: Math.round(elapsedSec),
        ledgerKey,
      });
    });
  } catch (err) {
    if (err && CHEAT_CODES.has(err.code)) await recordStrike(userId, err.code);
    throw err;
  }

  await syncPlayerLeaderboard(String(userId), result._lbProgress);
  delete result._lbProgress;
  return result;
}

/**
 * Replays ONE offline level-win event on the server. Every event is validated and rewarded
 * exactly like an online win; the client never supplies unlocks, stars totals or balances.
 */
async function applyOfflineLevelEvent(userId, ev) {
  let outcome;
  try {
    outcome = await runInTransaction(async (session) => {
      const opts = session ? { session } : {};

      const duplicate = await LevelSession.findOne({ userId, clientEventId: ev.eventId }, null, opts);
      if (duplicate) return { status: 'DUPLICATE', eventId: ev.eventId };

      const occurredMs = new Date(ev.occurredAt).getTime();
      const nowMs = Date.now();
      if (
        Number.isNaN(occurredMs) ||
        occurredMs > nowMs + ANTI_CHEAT.offlineEventFutureSkewSec * 1000 ||
        nowMs - occurredMs > ANTI_CHEAT.offlineEventMaxAgeDays * 24 * 60 * 60 * 1000
      ) {
        throw new BadRequestError('Event timestamp is outside the accepted window', 'EVENT_TIMESTAMP_INVALID');
      }
      if (ev.durationSec < ANTI_CHEAT.minDurationSec(ev.levelNumber)) {
        throw new BadRequestError('Reported duration is implausibly short', 'EVENT_DURATION_IMPLAUSIBLE');
      }

      const progress = await PlayerProgress.findOne({ userId }, null, opts);
      const unlocks = await PlayerUnlock.findOne({ userId }, null, opts);
      if (!progress || !unlocks) {
        throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
      }
      if (!isLevelAccessible(ev.levelNumber, progress, unlocks)) {
        throw new ForbiddenError(`Level ${ev.levelNumber} is locked`, 'LEVEL_LOCKED');
      }

      const [levelSession] = await LevelSession.create(
        [
          {
            userId,
            levelNumber: ev.levelNumber,
            startedAt: new Date(occurredMs - ev.durationSec * 1000),
            source: 'offline',
            clientEventId: ev.eventId,
          },
        ],
        opts
      );

      const applied = await applyCompletion({
        session,
        userId,
        levelNumber: ev.levelNumber,
        levelSession,
        progress,
        unlocks,
        payload: ev,
        serverDurationSec: ev.durationSec,
        ledgerKey: `offline_level:${String(userId)}:${ev.eventId}`,
      });

      return {
        status: 'ACCEPTED',
        eventId: ev.eventId,
        levelNumber: ev.levelNumber,
        rewards: applied.rewards,
        tierBonus: applied.tierBonus,
        _lbProgress: applied._lbProgress,
      };
    });
  } catch (err) {
    if (err instanceof AppError) {
      if (CHEAT_CODES.has(err.code)) await recordStrike(userId, err.code);
      return {
        status: 'REJECTED',
        eventId: ev.eventId,
        code: err.code,
        message: err.message,
        retryable: Boolean(err.details && err.details.retryable),
      };
    }
    throw err;
  }
  return outcome;
}

async function claimDoubleReward(userId, levelNumber, payload, reqIdempotencyKey) {
  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const levelSession = await LevelSession.findById(payload.sessionId, null, opts);

    if (
      !levelSession ||
      String(levelSession.userId) !== String(userId) ||
      levelSession.levelNumber !== levelNumber
    ) {
      throw new NotFoundError('Completed level session not found', 'SESSION_NOT_FOUND');
    }

    if (!levelSession.completedAt) {
      throw new BadRequestError('Level session is not completed yet', 'SESSION_NOT_COMPLETED');
    }

    if (!(levelSession.baseCoinsAwarded > 0)) {
      throw new BadRequestError('This win granted no coins, so there is nothing to double', 'NO_REWARD_TO_DOUBLE');
    }

    if (levelSession.doubleRewardClaimed) {
      throw new ConflictError(
        'Double reward already claimed for this level win',
        'DOUBLE_REWARD_ALREADY_CLAIMED'
      );
    }

    await verifyAndConsumeAdRewardToken(session, {
      userId,
      adRewardToken: payload.adRewardToken,
      purpose: `double_reward:level_${levelNumber}`,
    });

    const extraCoins = levelSession.baseCoinsAwarded;
    const ledgerKey =
      reqIdempotencyKey ||
      payload.idempotencyKey ||
      `double_reward:${String(userId)}:${String(levelSession._id)}`;

    const { wallet } = await applyWalletDelta(session, {
      userId,
      coinDelta: extraCoins,
      source: 'double_reward',
      idempotencyKey: ledgerKey,
      metadata: {
        levelNumber,
        sessionId: String(levelSession._id),
        adRewardToken: payload.adRewardToken,
      },
    });

    levelSession.doubleRewardClaimed = true;
    await levelSession.save(opts);

    return {
      sessionId: String(levelSession._id),
      levelNumber,
      extraCoinsCredited: extraCoins,
      wallet: {
        coins: wallet.coins,
        drills: wallet.drills,
        hammers: wallet.hammers,
        brooms: wallet.brooms,
      },
    };
  });
}

async function unlockLevel(userId, payload, reqIdempotencyKey) {
  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const unlocks = await PlayerUnlock.findOne({ userId }, null, opts);
    const wallet = await PlayerWallet.findOne({ userId }, null, opts);

    if (!unlocks || !wallet) {
      throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
    }

    if (unlocks.unlockedLevels.includes(payload.levelNumber)) {
      return {
        levelNumber: payload.levelNumber,
        alreadyUnlocked: true,
        method: payload.method,
        unlockedLevels: unlocks.unlockedLevels,
        wallet: {
          coins: wallet.coins,
          drills: wallet.drills,
          hammers: wallet.hammers,
          brooms: wallet.brooms,
        },
      };
    }

    let updatedWallet = wallet;
    if (payload.method === 'coins') {
      const ledgerKey =
        reqIdempotencyKey ||
        payload.idempotencyKey ||
        `unlock_level_coins:${String(userId)}:${payload.levelNumber}`;
      const res = await applyWalletDelta(session, {
        userId,
        coinDelta: -COSTS.levelUnlockCoins,
        source: 'level_unlock',
        idempotencyKey: ledgerKey,
        metadata: { levelNumber: payload.levelNumber, method: 'coins' },
      });
      updatedWallet = res.wallet;
    } else {
      await verifyAndConsumeAdRewardToken(session, {
        userId,
        adRewardToken: payload.adRewardToken,
        purpose: `unlock_level:${payload.levelNumber}`,
      });
    }

    unlocks.unlockedLevels = Array.from(
      new Set([...unlocks.unlockedLevels, payload.levelNumber])
    ).sort((a, b) => a - b);
    await unlocks.save(opts);

    return {
      levelNumber: payload.levelNumber,
      alreadyUnlocked: false,
      method: payload.method,
      coinsSpent: payload.method === 'coins' ? COSTS.levelUnlockCoins : 0,
      unlockedLevels: unlocks.unlockedLevels,
      wallet: {
        coins: updatedWallet.coins,
        drills: updatedWallet.drills,
        hammers: updatedWallet.hammers,
        brooms: updatedWallet.brooms,
      },
    };
  });
}

async function unlockTier(userId, payload, reqIdempotencyKey) {
  const tier = TIER_MAP[payload.tierId];
  if (!tier) {
    throw new BadRequestError('Invalid tierId', 'INVALID_TIER');
  }

  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const unlocks = await PlayerUnlock.findOne({ userId }, null, opts);
    const wallet = await PlayerWallet.findOne({ userId }, null, opts);

    if (!unlocks || !wallet) {
      throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
    }

    let updatedWallet = wallet;
    const unlockedTiersSet = new Set(unlocks.unlockedTiers);
    const unlockedLevelsSet = new Set(unlocks.unlockedLevels);

    if (payload.method === 'coins') {
      if (unlockedTiersSet.has(tier.id)) {
        return {
          tierId: tier.id,
          alreadyUnlocked: true,
          method: 'coins',
          unlockedTiers: unlocks.unlockedTiers,
          wallet: {
            coins: wallet.coins,
            drills: wallet.drills,
            hammers: wallet.hammers,
            brooms: wallet.brooms,
          },
        };
      }

      if (tier.unlockCostCoins > 0) {
        const ledgerKey =
          reqIdempotencyKey ||
          payload.idempotencyKey ||
          `unlock_tier_coins:${String(userId)}:${tier.id}`;
        const res = await applyWalletDelta(session, {
          userId,
          coinDelta: -tier.unlockCostCoins,
          source: 'tier_unlock',
          idempotencyKey: ledgerKey,
          metadata: { tierId: tier.id, method: 'coins' },
        });
        updatedWallet = res.wallet;
      }

      unlockedTiersSet.add(tier.id);
      for (let lvl = tier.startLevel; lvl <= tier.endLevel; lvl += 1) {
        unlockedLevelsSet.add(lvl);
      }
    } else {
      await verifyAndConsumeAdRewardToken(session, {
        userId,
        adRewardToken: payload.adRewardToken,
        purpose: `unlock_tier_entry:${tier.id}`,
      });
      unlockedTiersSet.add(tier.id);
      unlockedLevelsSet.add(tier.startLevel);
    }

    unlocks.unlockedTiers = Array.from(unlockedTiersSet);
    unlocks.unlockedLevels = Array.from(unlockedLevelsSet).sort((a, b) => a - b);
    await unlocks.save(opts);

    return {
      tierId: tier.id,
      entryLevel: tier.startLevel,
      fullTierUnlocked: payload.method === 'coins',
      method: payload.method,
      coinsSpent: payload.method === 'coins' ? tier.unlockCostCoins : 0,
      unlockedTiers: unlocks.unlockedTiers,
      unlockedLevelsCount: unlocks.unlockedLevels.length,
      wallet: {
        coins: updatedWallet.coins,
        drills: updatedWallet.drills,
        hammers: updatedWallet.hammers,
        brooms: updatedWallet.brooms,
      },
    };
  });
}

module.exports = {
  startLevel,
  completeLevel,
  applyOfflineLevelEvent,
  claimDoubleReward,
  unlockLevel,
  unlockTier,
};
