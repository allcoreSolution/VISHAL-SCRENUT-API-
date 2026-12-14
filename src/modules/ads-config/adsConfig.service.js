const crypto = require('crypto');
const mongoose = require('mongoose');
const env = require('../../config/env');
const { getRedis } = require('../../config/redis');
const { DEFAULT_REMOTE_CONFIG, TIERS, THEMES } = require('../../config/economy');
const { User, AdRewardToken, RemoteConfig } = require('../../models');
const { BadRequestError, UnauthorizedError } = require('../../utils/errors');

const BOOTSTRAP_CACHE_KEY = 'osn:config:bootstrap';
const BOOTSTRAP_CACHE_TTL_SEC = 60;

let verifierKeysCache = {
  fetchedAt: 0,
  keysById: new Map(),
};

function setTestAdMobPublicKey(keyId, pemPublicKey) {
  verifierKeysCache = {
    fetchedAt: Date.now() + 1000 * 60 * 60,
    keysById: new Map([[String(keyId), pemPublicKey]]),
  };
}

function clearAdMobKeysCache() {
  verifierKeysCache = { fetchedAt: 0, keysById: new Map() };
}

async function fetchAdMobPublicKey(keyId) {
  const now = Date.now();
  const twelveHoursMs = 12 * 60 * 60 * 1000;
  const strKeyId = String(keyId);

  if (verifierKeysCache.keysById.has(strKeyId) && now - verifierKeysCache.fetchedAt < twelveHoursMs) {
    return verifierKeysCache.keysById.get(strKeyId);
  }

  // Do not let a flood of unknown key ids turn into a flood of outbound fetches.
  if (!verifierKeysCache.keysById.has(strKeyId) && verifierKeysCache.fetchedAt > 0 && now - verifierKeysCache.fetchedAt < 60 * 1000) {
    return null;
  }

  const res = await fetch(env.ADMOB_SSV_KEYS_URL);
  if (!res.ok) {
    throw new BadRequestError('Failed to fetch AdMob SSV verifier keys', 'ADMOB_KEYS_FETCH_FAILED');
  }
  const body = await res.json();
  const nextMap = new Map();
  for (const entry of body.keys || []) {
    if (entry.keyId && entry.pem) {
      nextMap.set(String(entry.keyId), entry.pem);
    }
  }
  verifierKeysCache = { fetchedAt: now, keysById: nextMap };
  return nextMap.get(strKeyId) || null;
}

function base64UrlToBuffer(str) {
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

/**
 * AdMob signs the RAW (still URL-encoded) query string that precedes "&signature=".
 * It must not be decoded before verification, and the reward parameters we store are read
 * from that same signed string, never from unsigned values.
 */
async function handleAdMobSsvCallback(rawOriginalUrl) {
  const queryStart = rawOriginalUrl.indexOf('?');
  if (queryStart === -1) {
    throw new BadRequestError('Missing query string in SSV callback', 'SSV_INVALID_URL');
  }

  const rawQuery = rawOriginalUrl.slice(queryStart + 1);
  const sigMarkerIndex = rawQuery.indexOf('&signature=');
  if (sigMarkerIndex === -1) {
    throw new BadRequestError('Malformed SSV callback query string', 'SSV_MALFORMED_QUERY');
  }

  const signedMessage = rawQuery.slice(0, sigMarkerIndex);
  const trailer = new URLSearchParams(rawQuery.slice(sigMarkerIndex + 1));
  const signature = trailer.get('signature');
  const keyId = trailer.get('key_id');

  if (!signature || !keyId) {
    throw new BadRequestError(
      'Missing required AdMob SSV parameters (signature, key_id)',
      'SSV_MISSING_PARAMS'
    );
  }

  const pemPublicKey = await fetchAdMobPublicKey(keyId);
  if (!pemPublicKey) {
    throw new UnauthorizedError(`Unknown AdMob SSV key_id: ${keyId}`, 'SSV_UNKNOWN_KEY');
  }

  const verifier = crypto.createVerify('SHA256');
  verifier.update(signedMessage, 'utf8');
  verifier.end();

  let isValid = false;
  try {
    isValid = verifier.verify(pemPublicKey, base64UrlToBuffer(signature));
  } catch (_err) {
    isValid = false;
  }
  if (!isValid) {
    throw new UnauthorizedError('Invalid AdMob SSV cryptographic signature', 'SSV_INVALID_SIGNATURE');
  }

  // Everything below comes from the SIGNED portion of the URL.
  const signed = new URLSearchParams(signedMessage);
  const transactionId = signed.get('transaction_id');
  const userId = signed.get('user_id');
  const adUnit = signed.get('ad_unit');
  const rewardItem = signed.get('reward_item');
  const rewardAmount = signed.get('reward_amount');
  const customData = signed.get('custom_data');

  if (!transactionId) {
    throw new BadRequestError('Missing transaction_id in SSV callback', 'SSV_MISSING_PARAMS');
  }
  if (env.admobAdUnitIds.length > 0 && !env.admobAdUnitIds.includes(String(adUnit))) {
    throw new UnauthorizedError('Ad unit is not on the rewarded-ad allowlist', 'SSV_AD_UNIT_NOT_ALLOWED');
  }

  let validUserId = null;
  if (userId && mongoose.isValidObjectId(userId)) {
    const userExists = await User.exists({ _id: userId });
    if (userExists) validUserId = userExists._id;
  }

  const record = await AdRewardToken.findOneAndUpdate(
    { transactionId: String(transactionId) },
    {
      $setOnInsert: {
        transactionId: String(transactionId),
        userId: validUserId,
        adUnit: adUnit ? String(adUnit) : null,
        rewardItem: rewardItem ? String(rewardItem) : null,
        rewardAmount: rewardAmount ? Number(rewardAmount) || 1 : 1,
        customData: customData ? String(customData) : null,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );

  return {
    verified: true,
    transactionId: record.transactionId,
    adRewardToken: record.transactionId,
    bound: Boolean(record.userId),
  };
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function getBootstrapConfig({ appVersion } = {}) {
  let configMap = null;
  const redis = getRedis();

  try {
    const cached = await redis.get(BOOTSTRAP_CACHE_KEY);
    if (cached) {
      configMap = JSON.parse(cached);
    }
  } catch (_) {
    // Fallback to DB
  }

  if (!configMap) {
    const rows = await RemoteConfig.find().lean();
    configMap = { ...DEFAULT_REMOTE_CONFIG };
    for (const row of rows) {
      configMap[row.key] = row.value;
    }

    try {
      await redis.set(BOOTSTRAP_CACHE_KEY, JSON.stringify(configMap), 'EX', BOOTSTRAP_CACHE_TTL_SEC);
    } catch (_) {
      // Non-fatal
    }
  }

  const versionBelowMin =
    Boolean(appVersion) && compareSemver(appVersion, configMap.minSupportedVersion) < 0;

  return {
    ...configMap,
    forceUpdate: Boolean(configMap.forceUpdate || versionBelowMin),
    versionBelowMin,
    tiers: TIERS,
    themes: Object.values(THEMES),
    serverTimeUtc: new Date().toISOString(),
  };
}

async function invalidateBootstrapCache() {
  try {
    await getRedis().del(BOOTSTRAP_CACHE_KEY);
  } catch (_) {
    // Non-fatal
  }
}

module.exports = {
  handleAdMobSsvCallback,
  getBootstrapConfig,
  invalidateBootstrapCache,
  setTestAdMobPublicKey,
  clearAdMobKeysCache,
};
