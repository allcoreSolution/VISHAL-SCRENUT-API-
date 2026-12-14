const crypto = require('crypto');
const { google } = require('googleapis');
const env = require('../../config/env');
const { runInTransaction } = require('../../config/db');
const { DEFAULT_SHOP_CATALOG } = require('../../config/economy');
const { ShopCatalogItem, IapReceipt, PlayerWallet, PlayerUnlock } = require('../../models');
const { applyWalletDelta, clawbackWallet } = require('../../utils/wallet');
const { iapAccountId } = require('../../utils/iap');
const logger = require('../../utils/logger');
const { AppError, BadRequestError, ConflictError, ForbiddenError, NotFoundError } = require('../../utils/errors');

const MAX_ACK_ATTEMPTS = 10;

let cachedPublisherClient = null;
let customPlayVerifier = null;
let customPlayAcknowledger = null;

function setCustomPlayVerifier(fn) {
  customPlayVerifier = fn;
}

function setCustomPlayAcknowledger(fn) {
  customPlayAcknowledger = fn;
}

async function getAndroidPublisherClient() {
  if (cachedPublisherClient) return cachedPublisherClient;

  const authOptions = { scopes: ['https://www.googleapis.com/auth/androidpublisher'] };

  if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON.trim();
    const jsonStr = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    authOptions.credentials = JSON.parse(jsonStr);
  } else if (env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH) {
    authOptions.keyFile = env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH;
  } else {
    return null;
  }

  const auth = new google.auth.GoogleAuth(authOptions);
  cachedPublisherClient = google.androidpublisher({ version: 'v3', auth });
  return cachedPublisherClient;
}

/**
 * Verifies a purchase token directly with Google Play. The package name ALWAYS comes from
 * server configuration; the client can never choose which app the token is checked against.
 */
async function verifyWithGooglePlay({ productId, purchaseToken }) {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME;

  if (customPlayVerifier) {
    return customPlayVerifier({ packageName, productId, purchaseToken });
  }

  // Dev/test only: env validation guarantees this can never be enabled in production.
  if (env.ALLOW_MOCK_IAP && purchaseToken.startsWith('mock_token_')) {
    return {
      verified: true,
      orderId: `GPA.MOCK-${purchaseToken.slice(-8)}`,
      purchaseState: 0,
      consumptionState: 0,
      raw: { mock: true, productId, purchaseToken },
    };
  }

  const client = await getAndroidPublisherClient();
  if (!client) {
    throw new BadRequestError(
      'Google Play Developer API credentials are not configured on the server',
      'IAP_NOT_CONFIGURED'
    );
  }

  let data;
  try {
    const response = await client.purchases.products.get({ packageName, productId, token: purchaseToken });
    data = response.data || {};
  } catch (err) {
    throw new BadRequestError(
      'Google Play receipt verification failed',
      'IAP_VERIFICATION_FAILED',
      env.NODE_ENV === 'production' ? null : { reason: err.message }
    );
  }

  if (data.purchaseState !== 0) {
    throw new BadRequestError(
      `Google Play purchase is not completed (purchaseState=${data.purchaseState})`,
      'IAP_NOT_PURCHASED'
    );
  }
  if (data.productId && data.productId !== productId) {
    throw new BadRequestError('Purchase token does not belong to the requested product', 'IAP_PRODUCT_MISMATCH');
  }

  return {
    verified: true,
    orderId: data.orderId || null,
    purchaseState: data.purchaseState,
    consumptionState: data.consumptionState,
    acknowledgementState: data.acknowledgementState,
    obfuscatedExternalAccountId: data.obfuscatedExternalAccountId || null,
    raw: data,
  };
}

/** Purchases must be bound to the paying player (obfuscatedAccountId set by the Flutter client). */
function assertAccountBinding(userId, verification) {
  const bound = verification.obfuscatedExternalAccountId;
  if (bound) {
    if (bound !== iapAccountId(userId)) {
      throw new ForbiddenError('This purchase belongs to a different account', 'IAP_ACCOUNT_MISMATCH');
    }
    return;
  }
  if (env.IAP_REQUIRE_ACCOUNT_BINDING) {
    throw new BadRequestError(
      'Purchase is not bound to an account. Pass profile.iapAccountId as obfuscatedAccountId when launching billing.',
      'IAP_ACCOUNT_BINDING_REQUIRED'
    );
  }
}

/**
 * Google refunds un-acknowledged purchases after 3 days, so every credited purchase must be
 * consumed (consumables) or acknowledged. Failures are retried by retryPendingAcknowledgements().
 */
async function acknowledgeWithGooglePlay({ productId, purchaseToken, isConsumable, raw }) {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME;
  if (customPlayAcknowledger) return customPlayAcknowledger({ packageName, productId, purchaseToken, isConsumable });
  if (raw && raw.mock) return;
  if (isConsumable && raw && raw.consumptionState === 1) return;
  if (!isConsumable && raw && raw.acknowledgementState === 1) return;

  const client = await getAndroidPublisherClient();
  if (!client) throw new Error('Google Play API client not configured');

  if (isConsumable) {
    await client.purchases.products.consume({ packageName, productId, token: purchaseToken });
  } else {
    await client.purchases.products.acknowledge({ packageName, productId, token: purchaseToken, requestBody: {} });
  }
}

async function acknowledgeReceipt(receiptId) {
  const receipt = await IapReceipt.findById(receiptId);
  if (!receipt || receipt.ackState === 'DONE' || receipt.ackState === 'NOT_REQUIRED') return;
  if (receipt.status === 'REFUNDED') return;

  try {
    await acknowledgeWithGooglePlay({
      productId: receipt.productId,
      purchaseToken: receipt.purchaseToken,
      isConsumable: receipt.isConsumable,
      raw: receipt.rawResponse,
    });
    receipt.ackState = 'DONE';
    receipt.acknowledgedAt = new Date();
  } catch (err) {
    const alreadyDone = err && err.code === 400 && /(consum|acknowledg)/i.test(String(err.message));
    if (alreadyDone) {
      receipt.ackState = 'DONE';
      receipt.acknowledgedAt = new Date();
    } else {
      receipt.ackAttempts += 1;
      if (receipt.ackAttempts >= MAX_ACK_ATTEMPTS) receipt.ackState = 'FAILED';
      logger.error({ err: err.message, receiptId: String(receipt._id) }, 'Play acknowledge/consume failed');
    }
  }
  await receipt.save();
}

async function retryPendingAcknowledgements(limit = 50) {
  const pending = await IapReceipt.find({
    ackState: 'PENDING',
    ackAttempts: { $lt: MAX_ACK_ATTEMPTS },
    status: { $in: ['VERIFIED', 'RESTORED'] },
    createdAt: { $lt: new Date(Date.now() - 30 * 1000) },
  })
    .select('_id')
    .limit(limit)
    .lean();
  for (const row of pending) {
    // eslint-disable-next-line no-await-in-loop
    await acknowledgeReceipt(row._id);
  }
  return pending.length;
}

async function getShopCatalog({ includeInactive = false } = {}) {
  const filter = includeInactive ? {} : { isActive: true };
  const dbItems = await ShopCatalogItem.find(filter).sort({ sortOrder: 1 }).lean();

  const items =
    dbItems.length > 0
      ? dbItems
      : DEFAULT_SHOP_CATALOG.filter((i) => includeInactive || i.isActive);

  return {
    bundles: items.filter((item) => item.category === 'BUNDLE'),
    coinPacks: items.filter((item) => item.category === 'COINS'),
    items,
  };
}

async function findCatalogItem(productId) {
  const dbItem = await ShopCatalogItem.findOne({ productId }).lean();
  if (dbItem) return dbItem;
  return DEFAULT_SHOP_CATALOG.find((item) => item.productId === productId) || null;
}

async function findCatalogItem(productId) {
  const dbItem = await ShopCatalogItem.findOne({ productId }).lean();
  if (dbItem) return dbItem;
  return DEFAULT_SHOP_CATALOG.find((item) => item.productId === productId) || null;
}

function serializeWallet(wallet) {
  return { coins: wallet.coins, drills: wallet.drills, hammers: wallet.hammers, brooms: wallet.brooms };
}

/**
 * Verifies with Google, then (atomically) records the receipt and credits the wallet.
 * `receiptStatus` is VERIFIED for a live purchase and RESTORED for the restore flow.
 */
async function creditPurchase(userId, payload, receiptStatus = 'VERIFIED') {
  if (payload.packageName && payload.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME) {
    throw new BadRequestError('Unexpected package name', 'IAP_PACKAGE_MISMATCH');
  }

  const existingReceipt = await IapReceipt.findOne({ purchaseToken: payload.purchaseToken }).lean();
  if (existingReceipt) {
    throw new ConflictError(
      'This Google Play purchase token has already been verified and credited',
      'DUPLICATE_PURCHASE_TOKEN',
      {
        receiptId: String(existingReceipt._id),
        productId: existingReceipt.productId,
        creditedToCurrentPlayer: Boolean(existingReceipt.userId && String(existingReceipt.userId) === String(userId)),
      }
    );
  }

  const catalogItem = await findCatalogItem(payload.productId);
  if (!catalogItem || !catalogItem.isActive) {
    throw new NotFoundError(`Unknown or inactive shop product '${payload.productId}'`, 'UNKNOWN_PRODUCT');
  }

  const verification = await verifyWithGooglePlay({
    productId: payload.productId,
    purchaseToken: payload.purchaseToken,
  });
  assertAccountBinding(userId, verification);

  const credited = {
    coins: catalogItem.coins || 0,
    drills: catalogItem.drills || 0,
    hammers: catalogItem.hammers || 0,
    brooms: catalogItem.brooms || 0,
  };

  const result = await runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const doubleCheck = await IapReceipt.findOne({ purchaseToken: payload.purchaseToken }, null, opts).lean();
    if (doubleCheck) {
      throw new ConflictError(
        'This Google Play purchase token has already been verified',
        'DUPLICATE_PURCHASE_TOKEN'
      );
    }

    const [receipt] = await IapReceipt.create(
      [
        {
          userId,
          productId: catalogItem.productId,
          purchaseToken: payload.purchaseToken,
          orderId: payload.orderId || verification.orderId,
          platform: 'android',
          isConsumable: catalogItem.isConsumable,
          status: receiptStatus,
          credited,
          ackState: 'PENDING',
          rawResponse: verification.raw,
          verifiedAt: new Date(),
        },
      ],
      opts
    );

    const { wallet, transaction } = await applyWalletDelta(session, {
      userId,
      coinDelta: credited.coins,
      drillDelta: credited.drills,
      hammerDelta: credited.hammers,
      broomDelta: credited.brooms,
      source: receiptStatus === 'RESTORED' ? 'iap_google_restore' : 'iap_google',
      idempotencyKey: `iap_google:${payload.purchaseToken}`,
      metadata: {
        receiptId: String(receipt._id),
        productId: catalogItem.productId,
        orderId: receipt.orderId,
      },
    });

    return {
      verified: true,
      receiptId: String(receipt._id),
      productId: catalogItem.productId,
      orderId: receipt.orderId,
      credited,
      transactionId: String(transaction._id),
      wallet: serializeWallet(wallet),
    };
  });

  // Credit is committed; now tell Google so the purchase is not auto-refunded after 3 days.
  await acknowledgeReceipt(result.receiptId).catch((err) =>
    logger.error({ err: err.message }, 'Post-credit acknowledge failed (will be retried)')
  );
  return result;
}

async function verifyGooglePurchase(userId, payload) {
  return creditPurchase(userId, payload, 'VERIFIED');
}

/**
 * Restore: Play's queryPastPurchases only returns purchases that were never consumed, i.e. paid
 * for but possibly never credited (e.g. the app died before /verify-google). Each token is
 * verified and credited at most once; already-processed tokens are reported, never re-credited.
 */
async function restorePurchases(userId, payload) {
  const results = [];

  for (const purchase of payload.purchases || []) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const credited = await creditPurchase(userId, purchase, 'RESTORED');
      results.push({ productId: purchase.productId, status: 'CREDITED', receiptId: credited.receiptId, credited: credited.credited });
    } catch (err) {
      if (err instanceof AppError && err.code === 'DUPLICATE_PURCHASE_TOKEN') {
        const mine = err.details && err.details.creditedToCurrentPlayer;
        results.push({ productId: purchase.productId, status: mine ? 'ALREADY_PROCESSED' : 'OWNED_BY_ANOTHER_ACCOUNT' });
      } else if (err instanceof AppError) {
        results.push({ productId: purchase.productId, status: 'REJECTED', code: err.code, message: err.message });
      } else {
        throw err;
      }
    }
  }

  const [wallet, unlocks, receipts] = await Promise.all([
    PlayerWallet.findOne({ userId }).lean(),
    PlayerUnlock.findOne({ userId }).lean(),
    IapReceipt.find({ userId, status: { $in: ['VERIFIED', 'RESTORED'] } }).sort({ verifiedAt: -1 }).limit(50).lean(),
  ]);

  return {
    restoredCount: results.filter((r) => r.status === 'CREDITED').length,
    results,
    restoredPurchases: receipts.map((r) => ({
      receiptId: String(r._id),
      productId: r.productId,
      orderId: r.orderId,
      status: r.status,
      verifiedAt: r.verifiedAt,
    })),
    wallet: wallet ? serializeWallet(wallet) : null,
    unlocks: unlocks
      ? {
          unlockedLevels: unlocks.unlockedLevels,
          unlockedTiers: unlocks.unlockedTiers,
          unlockedThemes: unlocks.unlockedThemes,
        }
      : null,
  };
}

/**
 * Refund / chargeback handling (Play "voided purchase"). Marks the receipt REFUNDED and takes
 * back what was credited, never driving any balance below zero; the shortfall is recorded.
 */
async function handleVoidedPurchase({ purchaseToken }) {
  return runInTransaction(async (session) => {
    const opts = session ? { session } : {};
    const receipt = await IapReceipt.findOne({ purchaseToken }, null, opts);
    if (!receipt) return { status: 'UNKNOWN_RECEIPT' };
    if (receipt.status === 'REFUNDED') return { status: 'ALREADY_REFUNDED' };

    receipt.status = 'REFUNDED';
    receipt.refundedAt = new Date();

    let clawback = null;
    if (env.IAP_REFUND_CLAWBACK && receipt.userId && receipt.credited) {
      clawback = await clawbackWallet(session, {
        userId: receipt.userId,
        amounts: receipt.credited,
        source: 'iap_refund',
        idempotencyKey: `iap_refund:${purchaseToken}`,
        metadata: { receiptId: String(receipt._id), productId: receipt.productId },
      });
      receipt.clawbackDeficit = clawback.deficit;
    }
    await receipt.save(opts);

    logger.warn(
      { receiptId: String(receipt._id), userId: receipt.userId && String(receipt.userId), deficit: receipt.clawbackDeficit },
      'IAP refund processed'
    );
    return { status: 'REFUNDED', receiptId: String(receipt._id), clawback };
  });
}

module.exports = {
  getShopCatalog,
  verifyGooglePurchase,
  restorePurchases,
  handleVoidedPurchase,
  retryPendingAcknowledgements,
  setCustomPlayVerifier,
  setCustomPlayAcknowledger,
};
