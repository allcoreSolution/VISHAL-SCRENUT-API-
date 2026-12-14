const { runInTransaction } = require('../../config/db');
const { DAILY_REWARD_TABLE } = require('../../config/economy');
const { iapAccountId } = require('../../utils/iap');
const { LEGACY_CLIENT_FIELDS } = require('./player.validator');
const levelsService = require('../levels/levels.service');
const {
  User,
  PlayerProgress,
  PlayerLevelStar,
  PlayerUnlock,
  PlayerWallet,
  DailyReward,
} = require('../../models');
const {
  getUtcDateString,
  getYesterdayUtcDateString,
  getSecondsUntilNextUtcMidnight,
  getIsoWeekKey,
} = require('../../utils/time');
const { syncPlayerLeaderboard } = require('../../utils/leaderboard');
const { NotFoundError, BadRequestError } = require('../../utils/errors');

function computeDailyStatusSnapshot(log) {
  const todayUtc = getUtcDateString();
  const yesterdayUtc = getYesterdayUtcDateString();
  const lastClaim = log ? log.lastClaimDateUtc : null;
  const streakDay = log ? log.streakDay : 0;

  const alreadyClaimedToday = lastClaim === todayUtc;
  let currentDay = 1;
  let effectiveStreak = 0;

  if (alreadyClaimedToday) {
    currentDay = streakDay || 1;
    effectiveStreak = streakDay || 1;
  } else if (lastClaim === yesterdayUtc) {
    effectiveStreak = streakDay;
    currentDay = streakDay >= 7 ? 1 : streakDay + 1;
  } else {
    effectiveStreak = 0;
    currentDay = 1;
  }

  return {
    canClaim: !alreadyClaimedToday,
    currentDay,
    streak: effectiveStreak,
    lastClaimDateUtc: lastClaim,
    nextResetInSeconds: getSecondsUntilNextUtcMidnight(),
    todayReward: DAILY_REWARD_TABLE[currentDay - 1],
  };
}

async function getPlayerState(userId) {
  const [user, progress, levelStars, unlocks, wallet, dailyLog] = await Promise.all([
    User.findById(userId).lean(),
    PlayerProgress.findOne({ userId }).lean(),
    PlayerLevelStar.find({ userId }).lean(),
    PlayerUnlock.findOne({ userId }).lean(),
    PlayerWallet.findOne({ userId }).lean(),
    DailyReward.findOne({ userId }).lean(),
  ]);

  if (!user) {
    throw new NotFoundError('Player not found', 'PLAYER_NOT_FOUND');
  }

  const levelStarsMap = {};
  for (const row of levelStars) {
    levelStarsMap[String(row.levelNumber)] = {
      stars: row.stars,
      bestWaitingUsed: row.bestWaitingUsed,
    };
  }

  return {
    profile: {
      id: String(user._id),
      displayName: user.displayName,
      avatar: user.avatar,
      email: user.email || null,
      googleLinked: Boolean(user.googleId),
      iapAccountId: iapAccountId(user._id),
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
    },
    wallet: wallet
      ? {
          coins: wallet.coins,
          drills: wallet.drills,
          hammers: wallet.hammers,
          brooms: wallet.brooms,
        }
      : null,
    progress: progress
      ? {
          currentLevel: progress.currentLevel,
          highestLevel: progress.highestLevel,
          levelsWon: progress.levelsWon,
          totalStars: progress.totalStars,
          weeklyStars: progress.weeklyStars,
          syncVersion: progress.syncVersion,
          updatedAt: progress.updatedAt,
        }
      : null,
    preferences: progress
      ? {
          selectedThemeId: progress.selectedThemeId,
          soundEnabled: progress.soundEnabled,
          hapticsEnabled: progress.hapticsEnabled,
        }
      : null,
    unlocks: unlocks
      ? {
          unlockedLevels: unlocks.unlockedLevels,
          unlockedTiers: unlocks.unlockedTiers,
          unlockedThemes: unlocks.unlockedThemes,
        }
      : { unlockedLevels: [1], unlockedTiers: ['beginner'], unlockedThemes: ['classic_wood'] },
    levelStars: levelStarsMap,
    dailyRewards: computeDailyStatusSnapshot(dailyLog),
    serverTimeUtc: new Date().toISOString(),
  };
}

async function syncPlayerState(userId, payload, rawBody = {}) {
  const before = await PlayerProgress.findOne({ userId }).lean();
  if (!before) {
    throw new NotFoundError('Player state records not found', 'PLAYER_STATE_NOT_FOUND');
  }

  const conflictResolved = payload.clientSyncVersion < before.syncVersion;

  // 1. Replay offline events in chronological order; each is validated like an online win.
  const events = [...payload.events].sort(
    (a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime()
  );
  const accepted = [];
  const duplicates = [];
  const rejected = [];
  let latestProgress = null;

  for (const ev of events) {
    // eslint-disable-next-line no-await-in-loop
    const outcome = await levelsService.applyOfflineLevelEvent(userId, ev);
    if (outcome.status === 'ACCEPTED') {
      latestProgress = outcome._lbProgress;
      accepted.push({
        eventId: outcome.eventId,
        levelNumber: outcome.levelNumber,
        rewards: outcome.rewards,
        tierBonus: outcome.tierBonus,
      });
    } else if (outcome.status === 'DUPLICATE') {
      duplicates.push(outcome.eventId);
    } else {
      rejected.push({
        eventId: outcome.eventId,
        code: outcome.code,
        message: outcome.message,
        retryable: outcome.retryable,
      });
    }
  }

  // 2. Preferences (cosmetic only). A theme is honoured only if the server says it is unlocked.
  const [progress, unlocks] = await Promise.all([
    PlayerProgress.findOne({ userId }).lean(),
    PlayerUnlock.findOne({ userId }).lean(),
  ]);

  const ignoredClientFields = LEGACY_CLIENT_FIELDS.filter((f) => rawBody && rawBody[f] !== undefined);
  const set = {};
  if (payload.soundEnabled !== undefined) set.soundEnabled = payload.soundEnabled;
  if (payload.hapticsEnabled !== undefined) set.hapticsEnabled = payload.hapticsEnabled;
  if (payload.selectedThemeId !== undefined) {
    if (unlocks && unlocks.unlockedThemes.includes(payload.selectedThemeId)) {
      set.selectedThemeId = payload.selectedThemeId;
    } else {
      ignoredClientFields.push('selectedThemeId');
    }
  }
  if (payload.currentLevel !== undefined) {
    if (payload.currentLevel <= progress.highestLevel) set.currentLevel = payload.currentLevel;
    else ignoredClientFields.push('currentLevel');
  }

  await PlayerProgress.updateOne(
    { userId },
    { ...(Object.keys(set).length ? { $set: set } : {}), $inc: { syncVersion: 1 } }
  );

  const finalProgress = await PlayerProgress.findOne({ userId }).lean();
  await syncPlayerLeaderboard(String(userId), latestProgress || finalProgress);

  const snapshot = await getPlayerState(userId);
  return {
    conflictResolved,
    accepted,
    duplicates,
    rejected,
    ignoredClientFields,
    state: snapshot,
  };
}

async function updatePreferences(userId, payload) {
  const unlocks = await PlayerUnlock.findOne({ userId }).lean();
  if (!unlocks) {
    throw new NotFoundError('Player unlocks not found', 'PLAYER_NOT_FOUND');
  }

  if (payload.selectedThemeId && !unlocks.unlockedThemes.includes(payload.selectedThemeId)) {
    throw new BadRequestError(
      `Theme '${payload.selectedThemeId}' is not unlocked yet`,
      'THEME_LOCKED'
    );
  }

  await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const progressUpdate = {};
    if (payload.soundEnabled !== undefined) progressUpdate.soundEnabled = payload.soundEnabled;
    if (payload.hapticsEnabled !== undefined) progressUpdate.hapticsEnabled = payload.hapticsEnabled;
    if (payload.selectedThemeId !== undefined) progressUpdate.selectedThemeId = payload.selectedThemeId;

    if (Object.keys(progressUpdate).length > 0) {
      await PlayerProgress.updateOne({ userId }, { $set: progressUpdate }, opts);
    }

    const userUpdate = {};
    if (payload.displayName !== undefined) userUpdate.displayName = payload.displayName;
    if (payload.avatar !== undefined) userUpdate.avatar = payload.avatar;

    if (Object.keys(userUpdate).length > 0) {
      await User.updateOne({ _id: userId }, { $set: userUpdate }, opts);
    }
  });

  const [user, progress] = await Promise.all([
    User.findById(userId).select('_id displayName avatar').lean(),
    PlayerProgress.findOne({ userId })
      .select('selectedThemeId soundEnabled hapticsEnabled')
      .lean(),
  ]);

  return {
    profile: {
      id: String(user._id),
      displayName: user.displayName,
      avatar: user.avatar,
    },
    preferences: {
      selectedThemeId: progress.selectedThemeId,
      soundEnabled: progress.soundEnabled,
      hapticsEnabled: progress.hapticsEnabled,
    },
  };
}

module.exports = {
  computeDailyStatusSnapshot,
  getPlayerState,
  syncPlayerState,
  updatePreferences,
};
