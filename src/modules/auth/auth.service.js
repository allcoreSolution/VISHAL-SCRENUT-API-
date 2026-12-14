const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');
const env = require('../../config/env');
const { runInTransaction } = require('../../config/db');
const { STARTING_WALLET } = require('../../config/economy');
const {
  User,
  PlayerProgress,
  PlayerLevelStar,
  PlayerUnlock,
  PlayerWallet,
  WalletTransaction,
  DailyReward,
  IapReceipt,
  RefreshToken,
  LevelSession,
  AdRewardToken,
  AnalyticsEvent,
  IdempotencyRecord,
} = require('../../models');
const {
  signAccessToken,
  generateRefreshToken,
  hashToken,
  getRefreshTokenExpiryDate,
} = require('../../utils/jwt');
const { getIsoWeekKey } = require('../../utils/time');
const { removePlayerFromLeaderboards } = require('../../utils/leaderboard');
const { UnauthorizedError, BadRequestError } = require('../../utils/errors');
const { assertPlayIntegrity } = require('../../utils/playIntegrity');
const logger = require('../../utils/logger');

const googleOAuthClient = new OAuth2Client();

async function createInitialUserRecords(
  session,
  { guestDeviceId, guestSecretHash, googleId, email, displayName = 'Player', avatar = null }
) {
  const sessionOpts = session ? { session } : {};
  const userDoc = {
    displayName,
    avatar,
    lastLoginAt: new Date(),
  };
  if (guestDeviceId) userDoc.guestDeviceId = guestDeviceId;
  if (guestSecretHash) userDoc.guestSecretHash = guestSecretHash;
  if (googleId) userDoc.googleId = googleId;
  if (email) userDoc.email = email;

  const [user] = await User.create([userDoc], sessionOpts);

  await PlayerProgress.create(
    [
      {
        userId: user._id,
        currentLevel: 1,
        highestLevel: 1,
        levelsWon: 0,
        totalStars: 0,
        weeklyStars: 0,
        weeklyPeriodKey: getIsoWeekKey(),
        selectedThemeId: 'classic_wood',
        soundEnabled: true,
        hapticsEnabled: true,
        syncVersion: 1,
      },
    ],
    sessionOpts
  );

  await PlayerUnlock.create(
    [
      {
        userId: user._id,
        unlockedLevels: [1],
        unlockedTiers: ['beginner'],
        unlockedThemes: ['classic_wood'],
      },
    ],
    sessionOpts
  );

  await PlayerWallet.create(
    [
      {
        userId: user._id,
        coins: STARTING_WALLET.coins,
        drills: STARTING_WALLET.drills,
        hammers: STARTING_WALLET.hammers,
        brooms: STARTING_WALLET.brooms,
      },
    ],
    sessionOpts
  );

  await DailyReward.create(
    [
      {
        userId: user._id,
        streakDay: 0,
        lastClaimDateUtc: null,
        totalClaims: 0,
      },
    ],
    sessionOpts
  );

  return user;
}

async function issueTokenPair(user, deviceId = null, familyId = null) {
  const userIdStr = String(user._id);
  const accessToken = signAccessToken({ id: userIdStr, role: user.role });
  const rawRefreshToken = generateRefreshToken();
  const tokenHash = hashToken(rawRefreshToken);
  const expiresAt = getRefreshTokenExpiryDate();

  await RefreshToken.create({
    userId: user._id,
    tokenHash,
    deviceId,
    familyId: familyId || crypto.randomUUID(),
    expiresAt,
  });

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  };
}

function newDeviceSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

function secretMatches(provided, storedHash) {
  if (!provided || !storedHash) return false;
  const a = Buffer.from(hashToken(provided));
  const b = Buffer.from(storedHash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Guest accounts are protected by a server-issued device secret. The deviceId alone (which
 * may leak) is NOT enough to take over an existing guest account.
 */
async function guestLogin({ deviceId, deviceSecret, integrityToken, displayName, avatar }) {
  let isNewUser = false;
  let issuedSecret = null;
  let user = await User.findOne({ guestDeviceId: deviceId }).select('+guestSecretHash');

  if (!user) {
    await assertPlayIntegrity({ integrityToken, deviceId });
    issuedSecret = newDeviceSecret();
    try {
      user = await runInTransaction((session) =>
        createInitialUserRecords(session, {
          guestDeviceId: deviceId,
          guestSecretHash: hashToken(issuedSecret),
          displayName: displayName || `Player_${deviceId.slice(-4)}`,
          avatar: avatar || null,
        })
      );
      isNewUser = true;
    } catch (err) {
      // Lost a creation race for the same deviceId: fall through to the secret check below.
      if (!(err && err.code === 11000)) throw err;
      issuedSecret = null;
      user = await User.findOne({ guestDeviceId: deviceId }).select('+guestSecretHash');
      if (!user) throw err;
    }
  }

  if (!isNewUser) {
    if (user.guestSecretHash) {
      if (!secretMatches(deviceSecret, user.guestSecretHash)) {
        throw new UnauthorizedError('Invalid or missing device secret', 'DEVICE_SECRET_INVALID');
      }
    } else {
      // Legacy account created before device secrets existed: bind a secret on first login.
      issuedSecret = newDeviceSecret();
      user.guestSecretHash = hashToken(issuedSecret);
    }
    user.lastLoginAt = new Date();
    await user.save();
  }

  const tokens = await issueTokenPair(user, deviceId);
  return {
    isNewUser,
    user: {
      id: String(user._id),
      displayName: user.displayName,
      avatar: user.avatar,
      isGuest: !user.googleId,
      googleLinked: Boolean(user.googleId),
    },
    // Returned only when newly issued. The app must persist it in secure storage.
    ...(issuedSecret ? { deviceSecret: issuedSecret } : {}),
    tokens,
  };
}

async function verifyGoogleIdToken(idToken) {
  if (env.ALLOW_DEV_GOOGLE_TOKENS && idToken.startsWith('dev_google_')) {
    const suffix = idToken.slice('dev_google_'.length).trim();
    if (!suffix) {
      throw new BadRequestError('Invalid dev Google token', 'INVALID_GOOGLE_TOKEN');
    }
    return {
      googleId: `gid_${suffix}`,
      email: `${suffix}@example.com`,
      name: `Google_${suffix}`,
      picture: null,
    };
  }

  try {
    const ticket = await googleOAuthClient.verifyIdToken({
      idToken,
      audience: env.googleClientIds.length > 0 ? env.googleClientIds : undefined,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.sub) {
      throw new UnauthorizedError('Invalid Google ID token payload', 'INVALID_GOOGLE_TOKEN');
    }
    return {
      googleId: payload.sub,
      email: payload.email || undefined,
      name: payload.name || null,
      picture: payload.picture || null,
    };
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError('Google ID token verification failed', 'INVALID_GOOGLE_TOKEN');
  }
}

async function googleAuth({ idToken, deviceId, deviceSecret, displayName, avatar, currentUserId = null }) {
  const googleProfile = await verifyGoogleIdToken(idToken);
  const resolvedName = displayName || googleProfile.name || 'Player';
  const resolvedAvatar = avatar || googleProfile.picture || null;

  const existingGoogleUser = await User.findOne({ googleId: googleProfile.googleId });

  // Case 1: Google account already exists -> sign into existing cloud account
  if (existingGoogleUser) {
    existingGoogleUser.lastLoginAt = new Date();
    if (resolvedAvatar && !existingGoogleUser.avatar) {
      existingGoogleUser.avatar = resolvedAvatar;
    }
    await existingGoogleUser.save();

    const tokens = await issueTokenPair(existingGoogleUser, deviceId || null);
    return {
      action: 'SIGNED_IN_EXISTING',
      user: {
        id: String(existingGoogleUser._id),
        displayName: existingGoogleUser.displayName,
        avatar: existingGoogleUser.avatar,
        email: existingGoogleUser.email || null,
        isGuest: false,
        googleLinked: true,
      },
      tokens,
    };
  }

  // Case 2: Authenticated guest user (or matching deviceId) -> link Google to preserve progress
  // Linking requires proof of ownership of the guest account: a valid access token for it, or
  // its deviceId + device secret. A bare deviceId must never be enough (account takeover).
  let guestToLink = null;
  if (currentUserId) {
    guestToLink = await User.findById(currentUserId);
  } else if (deviceId && deviceSecret) {
    const candidate = await User.findOne({ guestDeviceId: deviceId }).select('+guestSecretHash');
    if (candidate && secretMatches(deviceSecret, candidate.guestSecretHash)) guestToLink = candidate;
  }

  if (guestToLink && !guestToLink.googleId) {
    guestToLink.googleId = googleProfile.googleId;
    if (googleProfile.email) guestToLink.email = googleProfile.email;
    if (guestToLink.displayName === 'Player') guestToLink.displayName = resolvedName;
    if (!guestToLink.avatar && resolvedAvatar) guestToLink.avatar = resolvedAvatar;
    guestToLink.lastLoginAt = new Date();
    await guestToLink.save();

    const tokens = await issueTokenPair(guestToLink, deviceId || guestToLink.guestDeviceId || null);
    return {
      action: 'LINKED_GUEST_ACCOUNT',
      user: {
        id: String(guestToLink._id),
        displayName: guestToLink.displayName,
        avatar: guestToLink.avatar,
        email: guestToLink.email || null,
        isGuest: false,
        googleLinked: true,
      },
      tokens,
    };
  }

  // Case 3: Brand new Google player
  const createdUser = await runInTransaction((session) =>
    createInitialUserRecords(session, {
      googleId: googleProfile.googleId,
      email: googleProfile.email,
      displayName: resolvedName,
      avatar: resolvedAvatar,
    })
  );

  const tokens = await issueTokenPair(createdUser, deviceId || null);
  return {
    action: 'CREATED_NEW_ACCOUNT',
    user: {
      id: String(createdUser._id),
      displayName: createdUser.displayName,
      avatar: createdUser.avatar,
      email: createdUser.email || null,
      isGuest: false,
      googleLinked: true,
    },
    tokens,
  };
}

async function refreshSession({ refreshToken }) {
  const tokenHash = hashToken(refreshToken);
  const now = new Date();

  // Atomic single-use rotation: only one concurrent caller can flip revokedAt from null.
  const rotated = await RefreshToken.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { revokedAt: now, revokeReason: 'ROTATED' } },
    { returnDocument: 'before' }
  );

  if (!rotated) {
    const old = await RefreshToken.findOne({ tokenHash }).lean();
    if (old && old.revokedAt) {
      const sinceRevokeSec = (now.getTime() - new Date(old.revokedAt).getTime()) / 1000;
      // A revoked token presented AFTER the grace window means it was stolen/replayed:
      // kill the whole token family so neither the thief nor the victim keeps a session.
      if (old.revokeReason === 'ROTATED' && sinceRevokeSec > env.REFRESH_REUSE_GRACE_SEC) {
        const familyFilter = old.familyId ? { familyId: old.familyId } : { userId: old.userId };
        await RefreshToken.updateMany(
          { ...familyFilter, revokedAt: null },
          { $set: { revokedAt: now, revokeReason: 'REUSE_DETECTED' } }
        );
        logger.warn({ userId: String(old.userId) }, 'Refresh token reuse detected; token family revoked');
        throw new UnauthorizedError('Refresh token reuse detected; please sign in again', 'REFRESH_TOKEN_REUSED');
      }
    }
    throw new UnauthorizedError('Refresh token is invalid or expired', 'INVALID_REFRESH_TOKEN');
  }

  const user = await User.findById(rotated.userId);
  if (!user) {
    throw new UnauthorizedError('Refresh token is invalid or expired', 'INVALID_REFRESH_TOKEN');
  }

  const tokens = await issueTokenPair(user, rotated.deviceId, rotated.familyId);
  return {
    user: {
      id: String(user._id),
      displayName: user.displayName,
      googleLinked: Boolean(user.googleId),
    },
    tokens,
  };
}

async function deleteAccount(userId) {
  await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    await PlayerProgress.deleteMany({ userId }, opts);
    await PlayerLevelStar.deleteMany({ userId }, opts);
    await PlayerWallet.deleteMany({ userId }, opts);
    await WalletTransaction.deleteMany({ userId }, opts);
    await PlayerUnlock.deleteMany({ userId }, opts);
    await DailyReward.deleteMany({ userId }, opts);
    // Purchase receipts are ANONYMISED, not deleted: the unique purchaseToken record must survive
    // so the same Google Play purchase can never be credited again to a new account.
    await IapReceipt.updateMany(
      { userId },
      {
        $set: {
          userId: null,
          deletedUserHash: crypto.createHash('sha256').update(String(userId)).digest('hex'),
          rawResponse: null,
        },
      },
      opts
    );
    await RefreshToken.deleteMany({ userId }, opts);
    await LevelSession.deleteMany({ userId }, opts);
    // Consumed ad tokens are kept (anonymised) so they cannot be replayed; unconsumed ones are removed.
    await AdRewardToken.deleteMany({ userId, consumedAt: null }, opts);
    await AdRewardToken.updateMany({ userId }, { $set: { userId: null } }, opts);
    await AnalyticsEvent.deleteMany({ userId }, opts);
    await IdempotencyRecord.deleteMany({ userId }, opts);
    await User.deleteOne({ _id: userId }, opts);
  });

  await removePlayerFromLeaderboards(String(userId));

  return {
    deleted: true,
    userId: String(userId),
    deletedAt: new Date().toISOString(),
  };
}

module.exports = {
  guestLogin,
  googleAuth,
  refreshSession,
  deleteAccount,
};
