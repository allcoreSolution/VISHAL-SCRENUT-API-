const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp, guest, request } = require('./helpers/testApp');
const env = require('../src/config/env');
const { getDbStatus } = require('../src/config/db');
const { User, RefreshToken, IapReceipt, PlayerWallet, AdRewardToken } = require('../src/models');
const { createRateLimiter } = require('../src/middlewares/rateLimit');
const express = require('express');

test.describe('Core: health, auth, sessions, account deletion', () => {
  let ctx;
  test.before(async () => { ctx = await startTestApp(); });
  test.after(async () => { await ctx.stop(); });

  test('MongoDB connection supports transactions; health + readiness + request id', async () => {
    const st = getDbStatus();
    assert.equal(st.connected, true);
    assert.equal(st.transactionsSupported, true);

    const health = await request(ctx.app).get('/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.data.status, 'ok');
    assert.ok(health.headers['x-request-id']);

    assert.equal((await request(ctx.app).get('/health/live')).status, 200);
    assert.equal((await request(ctx.app).get('/health/ready')).status, 200);
  });

  test('guest registration issues a device secret; deviceId alone cannot log in again', async () => {
    const p = await guest(ctx.app, 'device_core_001');
    assert.ok(p.deviceSecret && p.deviceSecret.length >= 32);

    // Duplicate device WITHOUT the secret is rejected (account takeover protection)
    const noSecret = await request(ctx.app).post('/api/v1/auth/guest').send({ deviceId: 'device_core_001' });
    assert.equal(noSecret.status, 401);
    assert.equal(noSecret.body.errors[0].code, 'DEVICE_SECRET_INVALID');

    const wrong = await request(ctx.app)
      .post('/api/v1/auth/guest')
      .send({ deviceId: 'device_core_001', deviceSecret: 'x'.repeat(40) });
    assert.equal(wrong.status, 401);

    // Duplicate device WITH the secret returns the same account
    const again = await request(ctx.app)
      .post('/api/v1/auth/guest')
      .send({ deviceId: 'device_core_001', deviceSecret: p.deviceSecret });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.isNewUser, false);
    assert.equal(again.body.data.user.id, p.userId);
    assert.equal(await User.countDocuments({ guestDeviceId: 'device_core_001' }), 1);
  });

  test('legacy guest accounts (no secret yet) get one bound on next login', async () => {
    const p = await guest(ctx.app);
    await User.collection.updateOne({ guestDeviceId: p.deviceId }, { $unset: { guestSecretHash: '' } });
    const res = await request(ctx.app).post('/api/v1/auth/guest').send({ deviceId: p.deviceId });
    assert.equal(res.status, 200);
    assert.ok(res.body.data.deviceSecret);
    const blocked = await request(ctx.app).post('/api/v1/auth/guest').send({ deviceId: p.deviceId });
    assert.equal(blocked.status, 401);
  });

  test('missing / malformed / tampered JWTs are rejected', async () => {
    assert.equal((await request(ctx.app).get('/api/v1/player/state')).status, 401);
    const bad = await request(ctx.app).get('/api/v1/player/state').set('Authorization', 'Bearer invalid.jwt.token');
    assert.equal(bad.status, 401);
    const p = await guest(ctx.app);
    const tampered = p.accessToken.slice(0, -3) + (p.accessToken.endsWith('aaa') ? 'bbb' : 'aaa');
    assert.equal((await request(ctx.app).get('/api/v1/player/state').set('Authorization', `Bearer ${tampered}`)).status, 401);
    const ok = await request(ctx.app).get('/api/v1/player/state').set(p.auth);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.wallet.coins, 100);
    assert.ok(ok.body.data.profile.iapAccountId);
  });

  test('refresh rotation is single-use, atomic, and detects reuse (family revoked)', async () => {
    const p = await guest(ctx.app);
    const r1 = await request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: p.refreshToken });
    assert.equal(r1.status, 200);
    const newRefresh = r1.body.data.tokens.refreshToken;
    assert.notEqual(newRefresh, p.refreshToken);

    // Immediate replay inside the grace window: plain 401, family stays alive
    const graceReplay = await request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: p.refreshToken });
    assert.equal(graceReplay.status, 401);
    assert.equal(graceReplay.body.errors[0].code, 'INVALID_REFRESH_TOKEN');
    const stillValid = await request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: newRefresh });
    assert.equal(stillValid.status, 200);
    const tip = stillValid.body.data.tokens.refreshToken;

    // Replay AFTER the grace window => theft assumed => whole family revoked
    await RefreshToken.updateMany({ userId: p.userId, revokeReason: 'ROTATED' }, { $set: { revokedAt: new Date(Date.now() - 60000) } });
    const reuse = await request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: p.refreshToken });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.errors[0].code, 'REFRESH_TOKEN_REUSED');
    const dead = await request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: tip });
    assert.equal(dead.status, 401);
  });

  test('concurrent refresh with the same token yields exactly one new session', async () => {
    const p = await guest(ctx.app);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => request(ctx.app).post('/api/v1/auth/refresh').send({ refreshToken: p.refreshToken }))
    );
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(results.filter((r) => r.status === 401).length, 5);
  });

  test('Google linking requires proof of guest ownership; dev tokens obey the flag', async () => {
    const victim = await guest(ctx.app, 'device_victim_01');

    // Attacker knows only the victim deviceId
    const attack = await request(ctx.app).post('/api/v1/auth/google').send({ idToken: 'dev_google_attacker1', deviceId: 'device_victim_01' });
    assert.equal(attack.status, 201);
    assert.equal(attack.body.data.action, 'CREATED_NEW_ACCOUNT');
    assert.notEqual(attack.body.data.user.id, victim.userId);

    // With the device secret the real owner can link
    const link = await request(ctx.app)
      .post('/api/v1/auth/google')
      .send({ idToken: 'dev_google_owner1', deviceId: 'device_victim_01', deviceSecret: victim.deviceSecret });
    assert.equal(link.status, 200);
    assert.equal(link.body.data.action, 'LINKED_GUEST_ACCOUNT');
    assert.equal(link.body.data.user.id, victim.userId);

    // A Google-created account's data is not reachable through guest login
    const g = await request(ctx.app).post('/api/v1/auth/guest').send({ deviceId: 'device_attacker_new' });
    assert.equal(g.status, 201);

    env.ALLOW_DEV_GOOGLE_TOKENS = false;
    try {
      const off = await request(ctx.app).post('/api/v1/auth/google').send({ idToken: 'dev_google_whatever' });
      assert.equal(off.status, 401);
    } finally {
      env.ALLOW_DEV_GOOGLE_TOKENS = true;
    }
  });

  test('account deletion removes player data but keeps anonymised receipts + consumed ad tokens', async () => {
    const p = await guest(ctx.app);
    await IapReceipt.create({ userId: p.userId, productId: 'coins_300', purchaseToken: 'tok_delete_keep_01', status: 'VERIFIED', rawResponse: { a: 1 } });
    await AdRewardToken.create({ transactionId: 'ad_del_consumed', userId: p.userId, consumedAt: new Date() });
    await AdRewardToken.create({ transactionId: 'ad_del_open', userId: p.userId });

    const del = await request(ctx.app).delete('/api/v1/account').set(p.auth);
    assert.equal(del.status, 200);
    assert.equal((await request(ctx.app).get('/api/v1/player/state').set(p.auth)).status, 401);
    assert.equal(await PlayerWallet.findOne({ userId: p.userId }), null);

    const receipt = await IapReceipt.findOne({ purchaseToken: 'tok_delete_keep_01' }).lean();
    assert.ok(receipt, 'receipt must survive for duplicate-token protection');
    assert.equal(receipt.userId, null);
    assert.ok(receipt.deletedUserHash);
    assert.ok(await AdRewardToken.findOne({ transactionId: 'ad_del_consumed' }));
    assert.equal(await AdRewardToken.findOne({ transactionId: 'ad_del_open' }), null);
  });

  test('rate limiter blocks excess requests (limiter enforced explicitly in test)', async () => {
    const app = express();
    app.use(createRateLimiter({ name: 't', windowMs: 60000, max: 2, enforceInTest: true }));
    app.get('/x', (_req, res) => res.json({ ok: true }));
    assert.equal((await request(app).get('/x')).status, 200);
    assert.equal((await request(app).get('/x')).status, 200);
    const blocked = await request(app).get('/x');
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.success, false);
  });
});
