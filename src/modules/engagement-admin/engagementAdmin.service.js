const mongoose = require('mongoose');
const { runInTransaction } = require('../../config/db');
const { getRedis } = require('../../config/redis');
const { DEFAULT_SHOP_CATALOG } = require('../../config/economy');
const {
  User,
  PlayerProgress,
  PlayerUnlock,
  PlayerWallet,
  WalletTransaction,
  DailyReward,
  IapReceipt,
  LevelSession,
  ShopCatalogItem,
  RemoteConfig,
  AnalyticsEvent,
  AdminAuditLog,
} = require('../../models');
const { GLOBAL_LB_KEY, getWeeklyLbKey } = require('../../utils/leaderboard');
const { getIsoWeekKey } = require('../../utils/time');
const { applyWalletDelta } = require('../../utils/wallet');
const { invalidateBootstrapCache } = require('../ads-config/adsConfig.service');
const { NotFoundError, BadRequestError } = require('../../utils/errors');
const { validateRemoteConfigValue } = require('../../utils/remoteConfig');

async function getLeaderboard({ type = 'global', limit = 50, offset = 0, currentUserId = null }) {
  const weekKey = getIsoWeekKey();
  const redis = getRedis();
  const lbKey = type === 'weekly' ? getWeeklyLbKey(weekKey) : GLOBAL_LB_KEY;

  const filter =
    type === 'weekly'
      ? { weeklyPeriodKey: weekKey, weeklyStars: { $gt: 0 }, leaderboardBanned: { $ne: true } }
      : { leaderboardBanned: { $ne: true } };
  const sort =
    type === 'weekly'
      ? { weeklyStars: -1, totalStars: -1, highestLevel: -1 }
      : { totalStars: -1, highestLevel: -1, updatedAt: 1 };

  const [rows, totalPlayers] = await Promise.all([
    PlayerProgress.find(filter)
      .sort(sort)
      .skip(offset)
      .limit(limit)
      .populate('userId', '_id displayName avatar')
      .lean(),
    PlayerProgress.countDocuments(filter),
  ]);

  const entries = rows.map((row, idx) => {
    const u = row.userId && typeof row.userId === 'object' ? row.userId : null;
    return {
      rank: offset + idx + 1,
      userId: u ? String(u._id) : String(row.userId),
      displayName: u ? u.displayName : 'Player',
      avatar: u ? u.avatar : null,
      totalStars: row.totalStars,
      weeklyStars: row.weeklyPeriodKey === weekKey ? row.weeklyStars : 0,
      highestLevel: row.highestLevel,
    };
  });

  let currentPlayer = null;
  if (currentUserId && mongoose.isValidObjectId(currentUserId)) {
    const myProgress = await PlayerProgress.findOne({ userId: currentUserId, leaderboardBanned: { $ne: true } })
      .populate('userId', '_id displayName avatar')
      .lean();

    if (myProgress) {
      let rank = null;
      try {
        const redisRank = await redis.zrevrank(lbKey, String(currentUserId));
        if (redisRank !== null && redisRank !== undefined) {
          rank = redisRank + 1;
        }
      } catch (_) {
        // Fallback to MongoDB count below
      }

      if (rank === null) {
        if (type === 'weekly') {
          if (myProgress.weeklyPeriodKey === weekKey && myProgress.weeklyStars > 0) {
            const ahead = await PlayerProgress.countDocuments({
              weeklyPeriodKey: weekKey,
              weeklyStars: { $gt: myProgress.weeklyStars },
            });
            rank = ahead + 1;
          }
        } else {
          const ahead = await PlayerProgress.countDocuments({
            $or: [
              { totalStars: { $gt: myProgress.totalStars } },
              {
                totalStars: myProgress.totalStars,
                highestLevel: { $gt: myProgress.highestLevel },
              },
            ],
          });
          rank = ahead + 1;
        }
      }

      const u = myProgress.userId && typeof myProgress.userId === 'object' ? myProgress.userId : null;
      currentPlayer = {
        rank,
        userId: u ? String(u._id) : String(myProgress.userId),
        displayName: u ? u.displayName : 'Player',
        avatar: u ? u.avatar : null,
        totalStars: myProgress.totalStars,
        weeklyStars: myProgress.weeklyPeriodKey === weekKey ? myProgress.weeklyStars : 0,
        highestLevel: myProgress.highestLevel,
      };
    }
  }

  return {
    type,
    ...(type === 'weekly' ? { weekKey } : {}),
    totalPlayers,
    limit,
    offset,
    entries,
    currentPlayer,
  };
}

async function ingestAnalyticsEvents(userId, events) {
  const docs = events.map((ev) => ({
    userId,
    eventName: ev.eventName,
    levelNumber: ev.levelNumber ?? null,
    tierId: ev.tierId ?? null,
    payload: ev.payload ?? null,
    clientTs: ev.clientTs ? new Date(ev.clientTs) : null,
  }));

  const inserted = await AnalyticsEvent.insertMany(docs, { ordered: false });
  return {
    accepted: inserted.length,
  };
}

async function adminLookupPlayer(adminId, identifier) {
  const orConditions = [
    { guestDeviceId: identifier },
    { googleId: identifier },
    { email: identifier.toLowerCase() },
  ];
  if (mongoose.isValidObjectId(identifier)) {
    orConditions.unshift({ _id: identifier });
  }

  const user = await User.findOne({ $or: orConditions }).lean();
  if (!user) {
    throw new NotFoundError(`Player '${identifier}' not found`, 'PLAYER_NOT_FOUND');
  }

  const [progress, unlocks, wallet, dailyReward, walletTransactions, iapReceipts] =
    await Promise.all([
      PlayerProgress.findOne({ userId: user._id }).lean(),
      PlayerUnlock.findOne({ userId: user._id }).lean(),
      PlayerWallet.findOne({ userId: user._id }).lean(),
      DailyReward.findOne({ userId: user._id }).lean(),
      WalletTransaction.find({ userId: user._id }).sort({ createdAt: -1 }).limit(25).lean(),
      IapReceipt.find({ userId: user._id }).sort({ verifiedAt: -1 }).limit(20).lean(),
    ]);

  await AdminAuditLog.create({
    adminId,
    action: 'PLAYER_LOOKUP',
    targetUserId: user._id,
    details: { identifierType: mongoose.isValidObjectId(identifier) ? 'id' : 'other' },
  });

  const { guestSecretHash: _omit, ...safeUser } = user;
  return {
    id: String(user._id),
    ...safeUser,
    progress,
    unlocks,
    wallet,
    dailyReward,
    walletTransactions,
    iapReceipts,
  };
}

async function adminGrantPlayerWallet(adminId, userId, payload) {
  if (!mongoose.isValidObjectId(userId)) {
    throw new BadRequestError('Invalid player userId', 'INVALID_USER_ID');
  }

  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const user = await User.findById(userId, null, opts);
    if (!user) {
      throw new NotFoundError(`Player '${userId}' not found`, 'PLAYER_NOT_FOUND');
    }

    const { wallet, transaction } = await applyWalletDelta(session, {
      userId: user._id,
      coinDelta: payload.coinDelta,
      drillDelta: payload.drillDelta,
      hammerDelta: payload.hammerDelta,
      broomDelta: payload.broomDelta,
      source: 'admin_grant',
      type: 'ADJUSTMENT',
      idempotencyKey: payload.idempotencyKey,
      metadata: {
        adminId,
        reason: payload.reason,
      },
    });

    await AdminAuditLog.create(
      [
        {
          adminId,
          action: 'PLAYER_WALLET_GRANT',
          targetUserId: user._id,
          details: {
            coinDelta: payload.coinDelta,
            drillDelta: payload.drillDelta,
            hammerDelta: payload.hammerDelta,
            broomDelta: payload.broomDelta,
            reason: payload.reason,
            transactionId: String(transaction._id),
          },
        },
      ],
      opts
    );

    return {
      userId: String(user._id),
      transactionId: String(transaction._id),
      reason: payload.reason,
      wallet: {
        coins: wallet.coins,
        drills: wallet.drills,
        hammers: wallet.hammers,
        brooms: wallet.brooms,
      },
    };
  });
}

async function adminUpdateShopItem(adminId, productId, payload) {
  let updated = await ShopCatalogItem.findOneAndUpdate(
    { productId },
    { $set: payload },
    { returnDocument: 'after', runValidators: true }
  ).lean();

  if (!updated) {
    const defaultItem = DEFAULT_SHOP_CATALOG.find((item) => item.productId === productId);
    if (!defaultItem) {
      throw new NotFoundError(`Shop product '${productId}' not found`, 'PRODUCT_NOT_FOUND');
    }
    const created = await ShopCatalogItem.create({ ...defaultItem, ...payload });
    updated = created.toObject();
  }

  await AdminAuditLog.create({
    adminId,
    action: 'SHOP_ITEM_UPDATE',
    details: { productId, changes: payload },
  });

  return updated;
}

async function adminUpdateRemoteConfig(adminId, key, rawValue) {
  const value = validateRemoteConfigValue(key, rawValue);
  const updated = await RemoteConfig.findOneAndUpdate(
    { key },
    { $set: { key, value } },
    { upsert: true, returnDocument: 'after' }
  ).lean();

  await invalidateBootstrapCache();

  await AdminAuditLog.create({
    adminId,
    action: 'REMOTE_CONFIG_UPDATE',
    details: { key, value },
  });

  return updated;
}

async function adminGetLevelDifficultyMetrics({ limit = 50 } = {}) {
  const [sessionStats, eventStats] = await Promise.all([
    LevelSession.aggregate([
      {
        $group: {
          _id: '$levelNumber',
          starts: { $sum: 1 },
          completions: { $sum: { $cond: [{ $ne: ['$completedAt', null] }, 1, 0] } },
          totalStarsSum: { $sum: { $ifNull: ['$starsEarned', 0] } },
          totalDurationSum: { $sum: { $ifNull: ['$durationSec', 0] } },
          durationCount: { $sum: { $cond: [{ $gt: ['$durationSec', 0] }, 1, 0] } },
        },
      },
    ]),
    AnalyticsEvent.aggregate([
      {
        $match: {
          levelNumber: { $ne: null },
          eventName: { $in: ['level_fail', 'booster_tap', 'revive_used'] },
        },
      },
      {
        $group: {
          _id: '$levelNumber',
          fails: { $sum: { $cond: [{ $eq: ['$eventName', 'level_fail'] }, 1, 0] } },
          boosterTaps: { $sum: { $cond: [{ $eq: ['$eventName', 'booster_tap'] }, 1, 0] } },
          revives: { $sum: { $cond: [{ $eq: ['$eventName', 'revive_used'] }, 1, 0] } },
        },
      },
    ]),
  ]);

  const merged = new Map();
  const ensure = (lvl) => {
    if (!merged.has(lvl)) {
      merged.set(lvl, {
        levelNumber: lvl,
        starts: 0,
        completions: 0,
        fails: 0,
        boosterTaps: 0,
        revives: 0,
        totalStarsSum: 0,
        totalDurationSum: 0,
        durationCount: 0,
      });
    }
    return merged.get(lvl);
  };

  for (const s of sessionStats) {
    const st = ensure(s._id);
    st.starts = s.starts;
    st.completions = s.completions;
    st.totalStarsSum = s.totalStarsSum;
    st.totalDurationSum = s.totalDurationSum;
    st.durationCount = s.durationCount;
  }

  for (const ev of eventStats) {
    const st = ensure(ev._id);
    st.fails = ev.fails;
    st.boosterTaps = ev.boosterTaps;
    st.revives = ev.revives;
  }

  const levels = Array.from(merged.values())
    .map((st) => {
      const attempts = Math.max(st.starts, st.completions + st.fails);
      return {
        levelNumber: st.levelNumber,
        starts: st.starts,
        completions: st.completions,
        fails: st.fails,
        failRatePercent: attempts > 0 ? Number(((st.fails / attempts) * 100).toFixed(2)) : 0,
        completionRatePercent:
          attempts > 0 ? Number(((st.completions / attempts) * 100).toFixed(2)) : 0,
        avgStars: st.completions > 0 ? Number((st.totalStarsSum / st.completions).toFixed(2)) : 0,
        avgDurationSec:
          st.durationCount > 0 ? Math.round(st.totalDurationSum / st.durationCount) : 0,
        boosterTaps: st.boosterTaps,
        revives: st.revives,
      };
    })
    .sort((a, b) => b.failRatePercent - a.failRatePercent || b.fails - a.fails)
    .slice(0, limit);

  return {
    totalTrackedLevels: merged.size,
    levels,
  };
}

module.exports = {
  getLeaderboard,
  ingestAnalyticsEvents,
  adminLookupPlayer,
  adminGrantPlayerWallet,
  adminUpdateShopItem,
  adminUpdateRemoteConfig,
  adminGetLevelDifficultyMetrics,
};
