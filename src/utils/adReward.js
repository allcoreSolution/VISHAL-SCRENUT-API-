const env = require('../config/env');
const { AdRewardToken } = require('../models');
const { BadRequestError, ConflictError } = require('./errors');

async function consumeMockToken(sessionOpts, { userId, adRewardToken, purpose }) {
  const existing = await AdRewardToken.findOne({ transactionId: adRewardToken }, null, sessionOpts);
  if (existing && existing.consumedAt) {
    throw new ConflictError('Ad reward token already consumed', 'AD_TOKEN_ALREADY_USED');
  }
  if (!existing) {
    const [created] = await AdRewardToken.create(
      [
        {
          transactionId: adRewardToken,
          userId,
          adUnit: 'mock-rewarded-unit',
          rewardItem: purpose,
          rewardAmount: 1,
          consumedAt: new Date(),
          consumedFor: purpose,
        },
      ],
      sessionOpts
    );
    return created;
  }
  existing.consumedAt = new Date();
  existing.consumedFor = purpose;
  existing.userId = userId;
  await existing.save(sessionOpts);
  return existing;
}

/**
 * Consumes a server-verified (AdMob SSV) reward token exactly once.
 * The token must have been verified by the SSV callback, be bound to this player, be fresh,
 * and (when the client declared a purpose via SSV custom_data) match the action being rewarded.
 */
async function verifyAndConsumeAdRewardToken(session, { userId, adRewardToken, purpose }) {
  if (!adRewardToken) {
    throw new BadRequestError('adRewardToken is required for rewarded ad actions', 'AD_TOKEN_REQUIRED');
  }

  const sessionOpts = session ? { session } : {};

  // Dev/test only: env validation guarantees this flag can never be true in production.
  if (env.ALLOW_MOCK_AD_TOKENS && adRewardToken.startsWith('mock_ad_')) {
    return consumeMockToken(sessionOpts, { userId, adRewardToken, purpose });
  }

  const record = await AdRewardToken.findOne({ transactionId: adRewardToken }, null, sessionOpts);
  if (!record) {
    throw new BadRequestError(
      'Invalid or unverified rewarded ad token (AdMob SSV callback not received)',
      'AD_TOKEN_INVALID'
    );
  }

  if (!record.userId) {
    throw new BadRequestError(
      'Ad reward token is not bound to a player (set the SSV user_id to the player id)',
      'AD_TOKEN_UNBOUND'
    );
  }
  if (String(record.userId) !== String(userId)) {
    throw new BadRequestError('Ad reward token belongs to another player', 'AD_TOKEN_USER_MISMATCH');
  }

  if (record.consumedAt) {
    throw new ConflictError('Ad reward token has already been used', 'AD_TOKEN_ALREADY_USED');
  }

  const ageMs = Date.now() - new Date(record.createdAt).getTime();
  if (ageMs > env.AD_TOKEN_TTL_MIN * 60 * 1000) {
    throw new BadRequestError('Ad reward token has expired', 'AD_TOKEN_EXPIRED');
  }

  if (record.customData && !purpose.startsWith(record.customData)) {
    throw new BadRequestError('Ad reward token was issued for a different action', 'AD_TOKEN_PURPOSE_MISMATCH');
  }

  const consumed = await AdRewardToken.findOneAndUpdate(
    { _id: record._id, consumedAt: null },
    { $set: { consumedAt: new Date(), consumedFor: purpose } },
    { returnDocument: 'after', ...sessionOpts }
  );

  if (!consumed) {
    throw new ConflictError('Ad reward token has already been used', 'AD_TOKEN_ALREADY_USED');
  }
  return consumed;
}

module.exports = { verifyAndConsumeAdRewardToken };
