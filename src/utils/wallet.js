const crypto = require('crypto');
const { PlayerWallet, WalletTransaction } = require('../models');
const { InsufficientFundsError, NotFoundError } = require('./errors');

async function applyWalletDelta(
  session,
  {
    userId,
    coinDelta = 0,
    drillDelta = 0,
    hammerDelta = 0,
    broomDelta = 0,
    source,
    idempotencyKey,
    metadata = null,
    type = null,
  }
) {
  const finalKey = idempotencyKey || `${source}:${userId}:${crypto.randomUUID()}`;
  const sessionOpts = session ? { session } : {};

  // Check for duplicate ledger entry (idempotency)
  const existingTx = await WalletTransaction.findOne({ idempotencyKey: finalKey }, null, sessionOpts);
  if (existingTx) {
    const wallet = await PlayerWallet.findOne({ userId }, null, sessionOpts);
    return { wallet, transaction: existingTx, duplicate: true };
  }

  // Build atomic conditional filter to strictly guarantee NO negative balances
  const balanceFilter = { userId };
  if (coinDelta < 0) balanceFilter.coins = { $gte: Math.abs(coinDelta) };
  if (drillDelta < 0) balanceFilter.drills = { $gte: Math.abs(drillDelta) };
  if (hammerDelta < 0) balanceFilter.hammers = { $gte: Math.abs(hammerDelta) };
  if (broomDelta < 0) balanceFilter.brooms = { $gte: Math.abs(broomDelta) };

  const updatedWallet = await PlayerWallet.findOneAndUpdate(
    balanceFilter,
    {
      $inc: {
        coins: coinDelta,
        drills: drillDelta,
        hammers: hammerDelta,
        brooms: broomDelta,
      },
    },
    { returnDocument: 'after', runValidators: true, ...sessionOpts }
  );

  if (!updatedWallet) {
    const currentWallet = await PlayerWallet.findOne({ userId }, null, sessionOpts);
    if (!currentWallet) {
      throw new NotFoundError('Player wallet not found', 'WALLET_NOT_FOUND');
    }
    throw new InsufficientFundsError('Insufficient wallet balance for this operation', {
      current: {
        coins: currentWallet.coins,
        drills: currentWallet.drills,
        hammers: currentWallet.hammers,
        brooms: currentWallet.brooms,
      },
      requestedDelta: {
        coins: coinDelta,
        drills: drillDelta,
        hammers: hammerDelta,
        brooms: broomDelta,
      },
    });
  }

  const inferredType =
    type ||
    (coinDelta < 0 || drillDelta < 0 || hammerDelta < 0 || broomDelta < 0
      ? coinDelta > 0 || drillDelta > 0 || hammerDelta > 0 || broomDelta > 0
        ? 'EXCHANGE'
        : 'DEBIT'
      : 'CREDIT');

  const [transaction] = await WalletTransaction.create(
    [
      {
        userId,
        type: inferredType,
        coinDelta,
        drillDelta,
        hammerDelta,
        broomDelta,
        source,
        idempotencyKey: finalKey,
        metadata,
      },
    ],
    sessionOpts
  );

  return { wallet: updatedWallet, transaction, duplicate: false };
}

/**
 * Refund claw-back: removes up to `amounts` from the wallet but NEVER drives a balance
 * negative. Returns what was actually taken and the shortfall (deficit) per field.
 */
async function clawbackWallet(session, { userId, amounts, source, idempotencyKey, metadata = null }) {
  const sessionOpts = session ? { session } : {};
  const wallet = await PlayerWallet.findOne({ userId }, null, sessionOpts);
  if (!wallet) return { taken: null, deficit: amounts, duplicate: false };

  const fields = { coins: 'coinDelta', drills: 'drillDelta', hammers: 'hammerDelta', brooms: 'broomDelta' };
  const taken = {};
  const deficit = {};
  const deltas = {};
  for (const [field, deltaKey] of Object.entries(fields)) {
    const want = Math.max(0, Number(amounts[field] || 0));
    const take = Math.min(want, wallet[field]);
    taken[field] = take;
    deficit[field] = want - take;
    deltas[deltaKey] = -take;
  }

  const result = await applyWalletDelta(session, {
    userId,
    ...deltas,
    source,
    idempotencyKey,
    type: 'ADJUSTMENT',
    metadata: { ...(metadata || {}), taken, deficit },
  });
  return { taken, deficit, duplicate: result.duplicate, wallet: result.wallet };
}

module.exports = { applyWalletDelta, clawbackWallet };
