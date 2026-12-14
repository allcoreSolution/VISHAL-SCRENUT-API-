const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestApp, guest, request, toB64Url } = require('./helpers/testApp');
const env = require('../src/config/env');
const { iapAccountId } = require('../src/utils/iap');
const shop = require('../src/modules/shop-iap/shopIap.service');
const rtdn = require('../src/modules/shop-iap/rtdn.service');
const { setTestAdMobPublicKey, clearAdMobKeysCache } = require('../src/modules/ads-config/adsConfig.service');
const { PlayerWallet, IapReceipt, AdRewardToken, WalletTransaction } = require('../src/models');

const wallet = async (userId) => PlayerWallet.findOne({ userId }).lean();
let tokenSeq = 0;
const newToken = () => `play_token_${Date.now()}_${tokenSeq++}_${crypto.randomUUID().slice(0, 8)}`;

test.describe('Payments & ads: Google Play IAP, refunds, AdMob SSV', () => {
  let ctx;
  let acks;
  test.before(async () => {
    ctx = await startTestApp();
    acks = [];
    shop.setCustomPlayAcknowledger(async (a) => { acks.push(a); });
  });
  test.after(async () => {
    shop.setCustomPlayVerifier(null);
    shop.setCustomPlayAcknowledger(null);
    rtdn.setRtdnAuthVerifier(null);
    clearAdMobKeysCache();
    await ctx.stop();
  });

  const verify = (p, body) => request(ctx.app).post('/api/v1/iap/verify-google').set(p.auth).send(body);

  test('mock purchase credits server-defined rewards, acknowledges/consumes, blocks duplicates', async () => {
    const p = await guest(ctx.app);
    const token = `mock_token_${newToken()}`;
    const res = await verify(p, { productId: 'bundle_beginner', purchaseToken: token });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.wallet.coins, 600);
    assert.equal(res.body.data.wallet.hammers, 5);

    const receipt = await IapReceipt.findOne({ purchaseToken: token }).lean();
    assert.equal(receipt.ackState, 'DONE');
    assert.ok(acks.some((a) => a.purchaseToken === token && a.isConsumable === true));
    assert.deepEqual(receipt.credited, { coins: 500, drills: 3, hammers: 3, brooms: 3 });

    const dup = await verify(p, { productId: 'bundle_beginner', purchaseToken: token });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.errors[0].code, 'DUPLICATE_PURCHASE_TOKEN');
    assert.equal(dup.body.errors[0].details.creditedToCurrentPlayer, true);

    // Another account cannot reuse the same token either
    const other = await guest(ctx.app);
    assert.equal((await verify(other, { productId: 'bundle_beginner', purchaseToken: token })).status, 409);
    assert.equal((await wallet(p.userId)).coins, 600);
  });

  test('unknown product and foreign package are rejected; client cannot pick the package', async () => {
    const p = await guest(ctx.app);
    const unknown = await verify(p, { productId: 'coins_999999', purchaseToken: `mock_token_${newToken()}` });
    assert.equal(unknown.status, 404);
    const pkg = await verify(p, { productId: 'coins_300', purchaseToken: `mock_token_${newToken()}`, packageName: 'com.evil.app' });
    assert.equal(pkg.status, 400);
    assert.equal(pkg.body.errors[0].code, 'IAP_PACKAGE_MISMATCH');
    assert.equal((await wallet(p.userId)).coins, 100);
  });

  test('parallel verification of one token credits exactly once', async () => {
    const p = await guest(ctx.app);
    const token = `mock_token_${newToken()}`;
    const results = await Promise.all(Array.from({ length: 6 }, () => verify(p, { productId: 'coins_1500', purchaseToken: token })));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409), results.map((r) => r.status).join(','));
    assert.equal((await wallet(p.userId)).coins, 1600);
    assert.equal(await IapReceipt.countDocuments({ purchaseToken: token }), 1);
    assert.equal(await WalletTransaction.countDocuments({ idempotencyKey: `iap_google:${token}` }), 1);
  });

  test('purchases are bound to the paying account (obfuscatedAccountId)', async () => {
    const p = await guest(ctx.app);
    env.IAP_REQUIRE_ACCOUNT_BINDING = true;
    try {
      let account = null;
      shop.setCustomPlayVerifier(async ({ productId }) => ({
        verified: true, orderId: 'GPA.1', purchaseState: 0, obfuscatedExternalAccountId: account, raw: { productId },
      }));

      account = null;
      const missing = await verify(p, { productId: 'coins_300', purchaseToken: newToken() });
      assert.equal(missing.status, 400);
      assert.equal(missing.body.errors[0].code, 'IAP_ACCOUNT_BINDING_REQUIRED');

      account = iapAccountId('someone-else');
      const mismatch = await verify(p, { productId: 'coins_300', purchaseToken: newToken() });
      assert.equal(mismatch.status, 403);
      assert.equal(mismatch.body.errors[0].code, 'IAP_ACCOUNT_MISMATCH');

      account = iapAccountId(p.userId);
      const good = await verify(p, { productId: 'coins_300', purchaseToken: newToken() });
      assert.equal(good.status, 200);
      assert.equal(good.body.data.wallet.coins, 400);

      const state = await request(ctx.app).get('/api/v1/player/state').set(p.auth);
      assert.equal(state.body.data.profile.iapAccountId, iapAccountId(p.userId));
    } finally {
      env.IAP_REQUIRE_ACCOUNT_BINDING = false;
      shop.setCustomPlayVerifier(null);
    }
  });

  test('a failed acknowledge is retried later and never loses the credit', async () => {
    const p = await guest(ctx.app);
    let fail = true;
    shop.setCustomPlayAcknowledger(async () => { if (fail) throw new Error('play api down'); });
    const token = `mock_token_${newToken()}`;
    const res = await verify(p, { productId: 'coins_300', purchaseToken: token });
    assert.equal(res.status, 200);
    let receipt = await IapReceipt.findOne({ purchaseToken: token });
    assert.equal(receipt.ackState, 'PENDING');
    assert.equal(receipt.ackAttempts, 1);

    fail = false;
    await IapReceipt.collection.updateOne({ _id: receipt._id }, { $set: { createdAt: new Date(Date.now() - 120000) } });
    await shop.retryPendingAcknowledgements();
    receipt = await IapReceipt.findOne({ purchaseToken: token });
    assert.equal(receipt.ackState, 'DONE');
    shop.setCustomPlayAcknowledger(async (a) => { acks.push(a); });
  });

  test('restore credits a paid-but-uncredited token once, reports duplicates and foreign tokens', async () => {
    const p = await guest(ctx.app);
    const other = await guest(ctx.app);
    const lost = `mock_token_${newToken()}`;
    const r1 = await request(ctx.app).post('/api/v1/iap/restore').set(p.auth).send({ purchases: [{ productId: 'coins_600', purchaseToken: lost }] });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.data.results[0].status, 'CREDITED');
    assert.equal(r1.body.data.wallet.coins, 700);

    const r2 = await request(ctx.app).post('/api/v1/iap/restore').set(p.auth).send({ purchases: [{ productId: 'coins_600', purchaseToken: lost }] });
    assert.equal(r2.body.data.results[0].status, 'ALREADY_PROCESSED');
    assert.equal(r2.body.data.wallet.coins, 700);

    const r3 = await request(ctx.app).post('/api/v1/iap/restore').set(other.auth).send({ purchases: [{ productId: 'coins_600', purchaseToken: lost }] });
    assert.equal(r3.body.data.results[0].status, 'OWNED_BY_ANOTHER_ACCOUNT');
    assert.equal((await wallet(other.userId)).coins, 100);

    assert.equal((await request(ctx.app).post('/api/v1/iap/restore').set(p.auth).send({ purchases: [] })).status, 200);
  });

  test('deleting an account does not make its purchase token reusable', async () => {
    const p = await guest(ctx.app);
    const token = `mock_token_${newToken()}`;
    assert.equal((await verify(p, { productId: 'coins_300', purchaseToken: token })).status, 200);
    assert.equal((await request(ctx.app).delete('/api/v1/account').set(p.auth)).status, 200);
    const fresh = await guest(ctx.app);
    assert.equal((await verify(fresh, { productId: 'coins_300', purchaseToken: token })).status, 409);
    assert.equal((await wallet(fresh.userId)).coins, 100);
  });

  test('RTDN refund: authenticated push only; claws back without going negative; idempotent', async () => {
    const p = await guest(ctx.app);
    const token = `mock_token_${newToken()}`;
    assert.equal((await verify(p, { productId: 'coins_300', purchaseToken: token })).status, 200); // 400 coins
    for (let i = 0; i < 3; i += 1) {
      await request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).send({ boosterType: 'drill', method: 'coins' }); // -300
    }
    assert.equal((await wallet(p.userId)).coins, 100);

    const message = (purchaseToken) => ({
      message: {
        data: Buffer.from(JSON.stringify({
          version: '1.0', packageName: env.GOOGLE_PLAY_PACKAGE_NAME, eventTimeMillis: String(Date.now()),
          voidedPurchaseNotification: { purchaseToken, orderId: 'GPA.1', productType: 2, refundType: 1 },
        })).toString('base64'),
      },
    });

    // No / invalid Google OIDC token => rejected
    assert.equal((await request(ctx.app).post('/api/v1/iap/rtdn').send(message(token))).status, 401);

    rtdn.setRtdnAuthVerifier(async (header) => {
      if (header !== 'Bearer good-push-token') throw Object.assign(new Error('bad'), { statusCode: 401, code: 'RTDN_UNAUTHORIZED', isOperational: true });
      return true;
    });
    // custom verifier throws a plain Error -> must not succeed
    const bad = await request(ctx.app).post('/api/v1/iap/rtdn').set('Authorization', 'Bearer nope').send(message(token));
    assert.notEqual(bad.status, 200);

    const ok = await request(ctx.app).post('/api/v1/iap/rtdn').set('Authorization', 'Bearer good-push-token').send(message(token));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.result, 'REFUNDED');

    const w = await wallet(p.userId);
    assert.equal(w.coins, 0); // took all that was left, never negative
    const receipt = await IapReceipt.findOne({ purchaseToken: token }).lean();
    assert.equal(receipt.status, 'REFUNDED');
    assert.equal(receipt.clawbackDeficit.coins, 200);

    const again = await request(ctx.app).post('/api/v1/iap/rtdn').set('Authorization', 'Bearer good-push-token').send(message(token));
    assert.equal(again.body.data.result, 'ALREADY_REFUNDED');
    assert.equal((await wallet(p.userId)).coins, 0);
    rtdn.setRtdnAuthVerifier(null);
  });

  // ------------------------------------------------------------------------- AdMob SSV
  const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signSsv = (params) => {
    const query = Object.entries(params).map(([k, v]) => `${k}=${v}`).join('&');
    const signer = crypto.createSign('SHA256');
    signer.update(query, 'utf8');
    signer.end();
    return `/api/v1/ads/ssv-callback?${query}&signature=${toB64Url(signer.sign(keys.privateKey))}&key_id=999123`;
  };
  const ssv = async (params) => request(ctx.app).get(signSsv(params));
  const acquireViaAd = (p, token) =>
    request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).send({ boosterType: 'drill', method: 'ad', adRewardToken: token });

  test('SSV verifies the RAW signed query (URL-encoded values) and rejects tampering', async () => {
    setTestAdMobPublicKey('999123', keys.publicKey.export({ type: 'spki', format: 'pem' }));
    const p = await guest(ctx.app);
    const base = { ad_network: '5450213213286189855', ad_unit: '12345', reward_amount: '1', reward_item: 'double%20coins', timestamp: '1700000000', transaction_id: 'ssv_raw_001', user_id: p.userId, custom_data: 'acquire_booster%3Adrill' };
    const url = signSsv(base);
    const good = await request(ctx.app).get(url);
    assert.equal(good.status, 200);
    assert.equal(good.body.data.bound, true);
    const rec = await AdRewardToken.findOne({ transactionId: 'ssv_raw_001' }).lean();
    assert.equal(rec.rewardItem, 'double coins');
    assert.equal(rec.customData, 'acquire_booster:drill');

    const tampered = await request(ctx.app).get(url.replace('reward_amount=1', 'reward_amount=999'));
    assert.equal(tampered.status, 401);
    assert.equal((await request(ctx.app).get('/api/v1/ads/ssv-callback?transaction_id=x&signature=abc&key_id=999123')).status, 401);
    assert.equal((await request(ctx.app).get('/api/v1/ads/ssv-callback?transaction_id=x')).status, 400);

    // The verified token is accepted once for the matching purpose and then burned
    const use = await acquireViaAd(p, 'ssv_raw_001');
    assert.equal(use.status, 200);
    assert.equal((await acquireViaAd(p, 'ssv_raw_001')).status, 409);
  });

  test('ad tokens are bound to the player, purpose and freshness', async () => {
    const p = await guest(ctx.app);
    const other = await guest(ctx.app);
    const mk = (id, extra = {}) => ssv({ ad_unit: '12345', reward_amount: '1', reward_item: 'x', timestamp: '1', transaction_id: id, ...extra });

    await mk('ssv_unbound_1');
    const unbound = await acquireViaAd(p, 'ssv_unbound_1');
    assert.equal(unbound.status, 400);
    assert.equal(unbound.body.errors[0].code, 'AD_TOKEN_UNBOUND');

    await mk('ssv_other_1', { user_id: other.userId });
    const stolen = await acquireViaAd(p, 'ssv_other_1');
    assert.equal(stolen.body.errors[0].code, 'AD_TOKEN_USER_MISMATCH');

    await mk('ssv_purpose_1', { user_id: p.userId, custom_data: 'unlock_tier' });
    const wrongPurpose = await acquireViaAd(p, 'ssv_purpose_1');
    assert.equal(wrongPurpose.body.errors[0].code, 'AD_TOKEN_PURPOSE_MISMATCH');

    await mk('ssv_old_1', { user_id: p.userId });
    await AdRewardToken.collection.updateOne({ transactionId: 'ssv_old_1' }, { $set: { createdAt: new Date(Date.now() - 3 * 3600 * 1000) } });
    const expired = await acquireViaAd(p, 'ssv_old_1');
    assert.equal(expired.body.errors[0].code, 'AD_TOKEN_EXPIRED');

    assert.equal((await acquireViaAd(p, 'ssv_never_seen')).body.errors[0].code, 'AD_TOKEN_INVALID');
    assert.equal((await wallet(p.userId)).drills, 2);
  });

  test('one ad token used by many parallel requests rewards exactly once', async () => {
    const p = await guest(ctx.app);
    await ssv({ ad_unit: '12345', reward_amount: '1', reward_item: 'x', timestamp: '1', transaction_id: 'ssv_race_1', user_id: p.userId });
    const results = await Promise.all(Array.from({ length: 6 }, () => acquireViaAd(p, 'ssv_race_1')));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409), results.map((r) => r.status).join(','));
    assert.equal((await wallet(p.userId)).drills, 3);
  });

  test('ad unit allowlist is enforced when configured; mock tokens are single-use', async () => {
    env.admobAdUnitIds = ['777'];
    try {
      const res = await ssv({ ad_unit: '12345', reward_amount: '1', reward_item: 'x', timestamp: '1', transaction_id: 'ssv_unit_1' });
      assert.equal(res.status, 401);
      assert.equal(res.body.errors[0].code, 'SSV_AD_UNIT_NOT_ALLOWED');
      assert.equal((await ssv({ ad_unit: '777', reward_amount: '1', reward_item: 'x', timestamp: '1', transaction_id: 'ssv_unit_2' })).status, 200);
    } finally {
      env.admobAdUnitIds = [];
    }
    const p = await guest(ctx.app);
    assert.equal((await acquireViaAd(p, 'mock_ad_single_use_1')).status, 200);
    assert.equal((await acquireViaAd(p, 'mock_ad_single_use_1')).status, 409);
    env.ALLOW_MOCK_AD_TOKENS = false;
    try {
      assert.equal((await acquireViaAd(p, 'mock_ad_single_use_2')).body.errors[0].code, 'AD_TOKEN_INVALID');
    } finally {
      env.ALLOW_MOCK_AD_TOKENS = true;
    }
  });
});
