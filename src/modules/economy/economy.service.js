const { runInTransaction } = require('../../config/db');
const { BOOSTER_DELTA_MAP, COSTS, THEMES } = require('../../config/economy');
const { PlayerProgress, PlayerUnlock, PlayerWallet } = require('../../models');
const { applyWalletDelta } = require('../../utils/wallet');
const { verifyAndConsumeAdRewardToken } = require('../../utils/adReward');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../utils/errors');

function serializeWallet(wallet) {
  return {
    coins: wallet.coins,
    drills: wallet.drills,
    hammers: wallet.hammers,
    brooms: wallet.brooms,
  };
}

async function useBooster(userId, payload, reqIdempotencyKey) {
  const deltaField = BOOSTER_DELTA_MAP[payload.boosterType];

  return runInTransaction(async (session) => {
    const { wallet, transaction } = await applyWalletDelta(session, {
      userId,
      [deltaField]: -1,
      source: 'booster_use',
      idempotencyKey: reqIdempotencyKey || payload.idempotencyKey,
      metadata: {
        boosterType: payload.boosterType,
        levelNumber: payload.levelNumber || null,
        sessionId: payload.sessionId || null,
      },
    });

    return {
      boosterType: payload.boosterType,
      consumed: 1,
      transactionId: String(transaction._id),
      wallet: serializeWallet(wallet),
    };
  });
}

async function acquireBooster(userId, payload, reqIdempotencyKey) {
  const deltaField = BOOSTER_DELTA_MAP[payload.boosterType];

  return runInTransaction(async (session) => {
    let coinDelta = 0;

    if (payload.method === 'coins') {
      coinDelta = -COSTS.boosterAcquireCoins;
    } else {
      await verifyAndConsumeAdRewardToken(session, {
        userId,
        adRewardToken: payload.adRewardToken,
        purpose: `acquire_booster:${payload.boosterType}`,
      });
    }

    const { wallet, transaction } = await applyWalletDelta(session, {
      userId,
      coinDelta,
      [deltaField]: 1,
      source: payload.method === 'coins' ? 'booster_acquire_coins' : 'booster_acquire_ad',
      idempotencyKey: reqIdempotencyKey || payload.idempotencyKey,
      metadata: {
        boosterType: payload.boosterType,
        method: payload.method,
        adRewardToken: payload.adRewardToken || null,
      },
    });

    return {
      boosterType: payload.boosterType,
      method: payload.method,
      added: 1,
      coinsSpent: payload.method === 'coins' ? COSTS.boosterAcquireCoins : 0,
      transactionId: String(transaction._id),
      wallet: serializeWallet(wallet),
    };
  });
}

async function reviveGame(userId, payload, reqIdempotencyKey) {
  return runInTransaction(async (session) => {
    let wallet;
    let transactionId = null;

    if (payload.method === 'coins') {
      const res = await applyWalletDelta(session, {
        userId,
        coinDelta: -COSTS.reviveCoins,
        source: 'game_revive_coins',
        idempotencyKey: reqIdempotencyKey || payload.idempotencyKey,
        metadata: {
          levelNumber: payload.levelNumber,
          sessionId: payload.sessionId || null,
        },
      });
      wallet = res.wallet;
      transactionId = String(res.transaction._id);
    } else {
      await verifyAndConsumeAdRewardToken(session, {
        userId,
        adRewardToken: payload.adRewardToken,
        purpose: `game_revive:level_${payload.levelNumber}`,
      });
      const res = await applyWalletDelta(session, {
        userId,
        coinDelta: 0,
        source: 'game_revive_ad',
        type: 'EVENT',
        idempotencyKey: reqIdempotencyKey || payload.idempotencyKey,
        metadata: {
          levelNumber: payload.levelNumber,
          sessionId: payload.sessionId || null,
          adRewardToken: payload.adRewardToken,
        },
      });
      wallet = res.wallet;
      transactionId = String(res.transaction._id);
    }

    return {
      revived: true,
      levelNumber: payload.levelNumber,
      method: payload.method,
      coinsSpent: payload.method === 'coins' ? COSTS.reviveCoins : 0,
      transactionId,
      wallet: serializeWallet(wallet),
    };
  });
}

async function unlockTheme(userId, payload, reqIdempotencyKey) {
  const theme = THEMES[payload.themeId];
  if (!theme) {
    throw new BadRequestError('Invalid themeId', 'INVALID_THEME');
  }

  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const progress = await PlayerProgress.findOne({ userId }, null, opts);
    const unlocks = await PlayerUnlock.findOne({ userId }, null, opts);
    const wallet = await PlayerWallet.findOne({ userId }, null, opts);

    if (!progress || !unlocks || !wallet) {
      throw new NotFoundError('Player state not found', 'PLAYER_NOT_FOUND');
    }

    if (unlocks.unlockedThemes.includes(theme.id)) {
      return {
        themeId: theme.id,
        alreadyUnlocked: true,
        unlockedThemes: unlocks.unlockedThemes,
        wallet: serializeWallet(wallet),
      };
    }

    let updatedWallet = wallet;
    let coinsSpent = 0;

    if (payload.method === 'milestone') {
      if (!theme.milestoneLevel) {
        throw new BadRequestError(
          `Theme '${theme.id}' cannot be unlocked via milestone; purchase with coins`,
          'THEME_NOT_MILESTONE'
        );
      }
      if (progress.highestLevel < theme.milestoneLevel) {
        throw new ForbiddenError(
          `Reach level ${theme.milestoneLevel} to unlock '${theme.name}'`,
          'MILESTONE_NOT_REACHED'
        );
      }
    } else if (theme.costCoins > 0) {
      const res = await applyWalletDelta(session, {
        userId,
        coinDelta: -theme.costCoins,
        source: 'theme_unlock',
        idempotencyKey:
          reqIdempotencyKey ||
          payload.idempotencyKey ||
          `theme_unlock:${String(userId)}:${theme.id}`,
        metadata: { themeId: theme.id, method: 'coins' },
      });
      updatedWallet = res.wallet;
      coinsSpent = theme.costCoins;
    }

    unlocks.unlockedThemes = Array.from(new Set([...unlocks.unlockedThemes, theme.id]));
    await unlocks.save(opts);

    return {
      themeId: theme.id,
      alreadyUnlocked: false,
      method: payload.method,
      coinsSpent,
      unlockedThemes: unlocks.unlockedThemes,
      wallet: serializeWallet(updatedWallet),
    };
  });
}

module.exports = {
  useBooster,
  acquireBooster,
  reviveGame,
  unlockTheme,
};
