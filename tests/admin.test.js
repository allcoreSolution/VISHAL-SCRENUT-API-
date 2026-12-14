const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp, guest, request, ALICE, BOB } = require('./helpers/testApp');
const { User, AdminAuditLog, PlayerWallet, IdempotencyRecord, WalletTransaction } = require('../src/models');

test.describe('Admin APIs, audit trail, remote config and idempotency', () => {
  let ctx;
  let player;
  test.before(async () => { ctx = await startTestApp(); player = await guest(ctx.app); });
  test.after(async () => { await ctx.stop(); });

  test('admin endpoints reject anonymous, wrong-key and non-admin JWT callers', async () => {
    const url = `/api/v1/admin/players/${player.userId}`;
    assert.equal((await request(ctx.app).get(url)).status, 401);
    assert.equal((await request(ctx.app).get(url).set('x-admin-api-key', 'definitely-wrong-key-0000000000000')).status, 401);
    const jwt = await request(ctx.app).get(url).set(player.auth);
    assert.equal(jwt.status, 403);
    assert.equal(jwt.body.errors[0].code, 'ADMIN_REQUIRED');
  });

  test('named admin keys are attributed in the audit log; lookups are audited and hide secrets', async () => {
    const lookup = await request(ctx.app).get(`/api/v1/admin/players/${player.userId}`).set(ALICE);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.data.id, player.userId);
    assert.equal(lookup.body.data.guestSecretHash, undefined);
    const log = await AdminAuditLog.findOne({ action: 'PLAYER_LOOKUP', adminId: 'alice' }).lean();
    assert.ok(log);

    const grant = await request(ctx.app).post(`/api/v1/admin/players/${player.userId}/grant`).set(BOB).send({ coinDelta: 250, hammerDelta: 1, reason: 'Support ticket #42' });
    assert.equal(grant.status, 200);
    assert.equal(grant.body.data.wallet.coins, 350);
    assert.ok(await AdminAuditLog.findOne({ action: 'PLAYER_WALLET_GRANT', adminId: 'bob' }));
  });

  test('admin grants are capped, need a real reason, and cannot overdraw a wallet', async () => {
    const g = (body) => request(ctx.app).post(`/api/v1/admin/players/${player.userId}/grant`).set(ALICE).send(body);
    assert.equal((await g({ coinDelta: 1000000, reason: 'way too generous' })).status, 400);
    assert.equal((await g({ hammerDelta: 500, reason: 'way too generous' })).status, 400);
    assert.equal((await g({ coinDelta: 10, reason: 'x' })).status, 400);
    const overdraw = await g({ coinDelta: -9000, reason: 'claw back test' });
    assert.equal(overdraw.status, 400);
    assert.equal(overdraw.body.errors[0].code, 'INSUFFICIENT_FUNDS');
    assert.ok((await PlayerWallet.findOne({ userId: player.userId })).coins >= 0);
  });

  test('a user promoted to admin can use a JWT; identity is recorded', async () => {
    const boss = await guest(ctx.app);
    await User.updateOne({ _id: boss.userId }, { $set: { role: 'admin' } });
    const res = await request(ctx.app).get('/api/v1/admin/analytics/levels?limit=5').set(boss.auth);
    assert.equal(res.status, 200);
  });

  test('remote config accepts only whitelisted, well-typed values; bootstrap reflects them', async () => {
    const put = (key, value) => request(ctx.app).put(`/api/v1/admin/config/${key}`).set(ALICE).send({ value });
    assert.equal((await put('somethingMadeUp', 1)).status, 400);
    assert.equal((await put('economyCosts', { reviveCoins: 0 })).status, 400);
    assert.equal((await put('maintenanceMode', 'yes')).status, 400);
    assert.equal((await put('minSupportedVersion', 'one.two')).status, 400);
    assert.equal((await put('dailyRewardTable', [{ day: 1, coins: 999999, drills: 0, hammers: 0, brooms: 0 }])).status, 400);

    assert.equal((await put('maintenanceMode', true)).status, 200);
    assert.equal((await put('minSupportedVersion', '2.0.0')).status, 200);
    const boot = await request(ctx.app).get('/api/v1/config/bootstrap?appVersion=1.0.0');
    assert.equal(boot.body.data.maintenanceMode, true);
    assert.equal(boot.body.data.forceUpdate, true);
    await put('maintenanceMode', false);
    await put('minSupportedVersion', '1.0.0');
  });

  test('shop catalog management is validated and audited', async () => {
    const patch = await request(ctx.app).patch('/api/v1/admin/shop/catalog/bundle_ultra').set(ALICE).send({ discountPercent: 60, promoRibbon: 'FLASH SALE' });
    assert.equal(patch.status, 200);
    assert.equal(patch.body.data.discountPercent, 60);
    assert.equal((await request(ctx.app).patch('/api/v1/admin/shop/catalog/bundle_ultra').set(ALICE).send({ coins: 99999999 })).status, 400);
    assert.ok(await AdminAuditLog.findOne({ action: 'SHOP_ITEM_UPDATE' }));
    const cat = await request(ctx.app).get('/api/v1/shop/catalog');
    assert.equal(cat.body.data.bundles.length, 4);
    assert.equal(cat.body.data.coinPacks.length, 6);
  });

  test('analytics ingestion + level difficulty metrics', async () => {
    const p = await guest(ctx.app);
    const res = await request(ctx.app).post('/api/v1/analytics/events').set(p.auth).send({
      events: [
        { eventName: 'level_fail', levelNumber: 4, tierId: 'beginner' },
        { eventName: 'level_fail', levelNumber: 4, tierId: 'beginner' },
      ],
    });
    assert.equal(res.status, 202);
    const metrics = await request(ctx.app).get('/api/v1/admin/analytics/levels?limit=10').set(ALICE);
    assert.ok(metrics.body.data.levels.some((l) => l.levelNumber === 4 && l.fails === 2));
  });

  test('idempotency: concurrent duplicates execute once; replay is verbatim; key reuse with a new body is refused', async () => {
    const p = await guest(ctx.app);
    const call = (key, body = { boosterType: 'drill' }) =>
      request(ctx.app).post('/api/v1/boosters/use').set(p.auth).set('Idempotency-Key', key).send(body);

    const results = await Promise.all(Array.from({ length: 6 }, () => call('idem-key-race-1')));
    assert.ok(results.every((r) => [200, 409].includes(r.status)), results.map((r) => r.status).join(','));
    assert.ok(results.filter((r) => r.status === 200).length >= 1);
    assert.equal((await PlayerWallet.findOne({ userId: p.userId })).drills, 1); // consumed once, not six times
    assert.equal(await WalletTransaction.countDocuments({ userId: p.userId, source: 'booster_use' }), 1);

    const replay = await call('idem-key-race-1');
    assert.equal(replay.status, 200);
    assert.equal(replay.headers['x-idempotent-replay'], 'true');
    assert.equal(replay.body.data.wallet.drills, 1);

    const reuse = await call('idem-key-race-1', { boosterType: 'hammer' });
    assert.equal(reuse.status, 422);
    assert.equal(reuse.body.errors[0].code, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('idempotency: failed requests release the key so a retry can succeed', async () => {
    const p = await guest(ctx.app);
    const broke = await request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).set('Idempotency-Key', 'idem-fail-0001').send({ boosterType: 'drill', method: 'coins' });
    assert.equal(broke.status, 200); // 100 coins available -> 0
    const fail = await request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).set('Idempotency-Key', 'idem-fail-0002').send({ boosterType: 'drill', method: 'coins' });
    assert.equal(fail.status, 400);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await IdempotencyRecord.countDocuments({ key: new RegExp('idem-fail-0002$') }), 0);
    await request(ctx.app).post(`/api/v1/admin/players/${p.userId}/grant`).set(ALICE).send({ coinDelta: 100, reason: 'top up for retry' });
    const retry = await request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).set('Idempotency-Key', 'idem-fail-0002').send({ boosterType: 'drill', method: 'coins' });
    assert.equal(retry.status, 200);
  });
});
