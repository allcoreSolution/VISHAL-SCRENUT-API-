const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp, guest, startLevel, winLevel, request } = require('./helpers/testApp');
const env = require('../src/config/env');
const { ANTI_CHEAT } = require('../src/config/economy');
const { PlayerProgress, PlayerWallet, WalletTransaction, LevelSession, PlayerUnlock } = require('../src/models');

test.describe('Gameplay: sync, anti-cheat, levels, wallet, daily rewards', () => {
  let ctx;
  test.before(async () => { ctx = await startTestApp(); });
  test.after(async () => { await ctx.stop(); });

  test('PUT /player/sync ignores client-authoritative unlocks, stars and levels', async () => {
    const p = await guest(ctx.app);
    const res = await request(ctx.app)
      .put('/api/v1/player/sync')
      .set(p.auth)
      .send({
        clientSyncVersion: 0,
        highestLevel: 500,
        levelsWon: 500,
        levelStars: { '1': { stars: 3 }, '250': { stars: 3 } },
        unlockedLevels: [1, 2, 3, 400, 500],
        unlockedTiers: ['legend', 'master'],
        unlockedThemes: ['obsidian_gold', 'royal_brass'],
        selectedThemeId: 'obsidian_gold',
        soundEnabled: false,
      });
    assert.equal(res.status, 200);
    const st = res.body.data.state;
    assert.equal(st.progress.highestLevel, 1);
    assert.equal(st.progress.totalStars, 0);
    assert.deepEqual(st.unlocks.unlockedLevels, [1]);
    assert.deepEqual(st.unlocks.unlockedThemes, ['classic_wood']);
    assert.equal(st.preferences.selectedThemeId, 'classic_wood');
    assert.equal(st.preferences.soundEnabled, false); // harmless preference is honoured
    assert.equal(st.wallet.coins, 100);
    for (const f of ['highestLevel', 'levelsWon', 'levelStars', 'unlockedLevels', 'unlockedTiers', 'unlockedThemes', 'selectedThemeId']) {
      assert.ok(res.body.data.ignoredClientFields.includes(f), `${f} should be reported as ignored`);
    }
  });

  test('offline events are replayed + validated server-side (dedupe, locked, implausible, stale)', async () => {
    const p = await guest(ctx.app);
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    const body = {
      events: [
        { eventId: 'evt-0001-aaaa', levelNumber: 1, stars: 3, durationSec: 30, occurredAt: iso(now - 120000) },
        { eventId: 'evt-0002-aaaa', levelNumber: 2, stars: 2, durationSec: 30, occurredAt: iso(now - 90000) },
        { eventId: 'evt-0003-aaaa', levelNumber: 50, stars: 3, durationSec: 30, occurredAt: iso(now - 60000) }, // locked
        { eventId: 'evt-0004-aaaa', levelNumber: 3, stars: 3, durationSec: 1, occurredAt: iso(now - 50000) }, // too fast
        { eventId: 'evt-0005-aaaa', levelNumber: 3, stars: 3, durationSec: 30, occurredAt: iso(now - 40 * 86400000) }, // stale
      ],
    };
    const res = await request(ctx.app).put('/api/v1/player/sync').set(p.auth).send(body);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data.accepted.map((a) => a.eventId), ['evt-0001-aaaa', 'evt-0002-aaaa']);
    const codes = Object.fromEntries(res.body.data.rejected.map((r) => [r.eventId, r.code]));
    assert.equal(codes['evt-0003-aaaa'], 'LEVEL_LOCKED');
    assert.equal(codes['evt-0004-aaaa'], 'EVENT_DURATION_IMPLAUSIBLE');
    assert.equal(codes['evt-0005-aaaa'], 'EVENT_TIMESTAMP_INVALID');
    const st = res.body.data.state;
    assert.equal(st.progress.totalStars, 5);
    assert.equal(st.progress.highestLevel, 3);
    assert.equal(st.wallet.coins, 100 + 50 + 40);

    // Re-sending the same batch never double-rewards
    const again = await request(ctx.app).put('/api/v1/player/sync').set(p.auth).send(body);
    assert.deepEqual(again.body.data.duplicates, ['evt-0001-aaaa', 'evt-0002-aaaa']);
    assert.equal(again.body.data.state.wallet.coins, 190);

    const prog = await PlayerProgress.findOne({ userId: p.userId }).lean();
    // Only the implausible-duration event counts as cheating, and re-sending a rejected event
    // (clients must drop rejected events) is struck again: 1 per batch => 2 here.
    assert.equal(prog.cheatStrikes, 2);
  });

  test('level completion requires a started session and a plausible duration', async () => {
    const p = await guest(ctx.app);
    const noSession = await request(ctx.app).post('/api/v1/levels/1/complete').set(p.auth).send({ stars: 3 });
    assert.equal(noSession.status, 400);

    const start = await request(ctx.app).post('/api/v1/levels/1/start').set(p.auth);
    assert.equal(start.status, 201);
    const instant = await request(ctx.app)
      .post('/api/v1/levels/1/complete')
      .set(p.auth)
      .send({ sessionId: start.body.data.sessionId, stars: 3, durationSec: 40 });
    assert.equal(instant.status, 400);
    assert.equal(instant.body.errors[0].code, 'COMPLETION_TOO_FAST');
    assert.equal((await PlayerWallet.findOne({ userId: p.userId })).coins, 100);

    // Claiming a longer duration than the server actually observed is rejected as well
    const sid = await startLevel(ctx.app, p, 1, 60);
    const lie = await request(ctx.app)
      .post('/api/v1/levels/1/complete')
      .set(p.auth)
      .send({ sessionId: sid, stars: 3, durationSec: 5000 });
    assert.equal(lie.body.errors[0].code, 'DURATION_MISMATCH');

    // A locked level cannot even be started
    assert.equal((await request(ctx.app).post('/api/v1/levels/40/start').set(p.auth)).status, 403);
  });

  test('starting a new level abandons the previous session; sessions complete only once', async () => {
    const p = await guest(ctx.app);
    const first = await startLevel(ctx.app, p, 1);
    await startLevel(ctx.app, p, 1);
    const abandoned = await request(ctx.app)
      .post('/api/v1/levels/1/complete')
      .set(p.auth)
      .send({ sessionId: first, stars: 3, durationSec: 60 });
    assert.equal(abandoned.status, 400);
    assert.equal(abandoned.body.errors[0].code, 'SESSION_ABANDONED');

    const win = await winLevel(ctx.app, p, 1, 3);
    assert.equal(win.status, 200);
    assert.equal(win.body.data.rewards.baseCoins, 50);
    const sid = (await LevelSession.findOne({ userId: p.userId, completedAt: { $ne: null } })).id;
    const dup = await request(ctx.app)
      .post('/api/v1/levels/1/complete')
      .set(p.auth)
      .send({ sessionId: sid, stars: 3, durationSec: 60 });
    assert.equal(dup.status, 409);
  });

  test('replaying a won level cannot farm coins; only newly earned stars pay', async () => {
    const p = await guest(ctx.app);
    const w1 = await winLevel(ctx.app, p, 1, 1);
    assert.equal(w1.body.data.rewards.baseCoins, 30); // 20 + 1*10
    let coins = w1.body.data.wallet.coins;
    for (let i = 0; i < 3; i += 1) {
      const replay = await winLevel(ctx.app, p, 1, 1);
      assert.equal(replay.status, 200);
      assert.equal(replay.body.data.rewards.totalCoinsCredited, 0);
      assert.equal(replay.body.data.rewards.canDoubleReward, false);
      assert.equal(replay.body.data.wallet.coins, coins);
    }
    const better = await winLevel(ctx.app, p, 1, 3); // +2 stars
    assert.equal(better.body.data.rewards.baseCoins, 20);
    coins += 20;
    assert.equal(better.body.data.wallet.coins, coins);
    assert.equal(better.body.data.progress.levelsWon, 1);
    assert.equal(better.body.data.progress.totalStars, 3);
  });

  test('daily new-level cap stops scripted progression sweeps', async () => {
    const p = await guest(ctx.app);
    const original = ANTI_CHEAT.maxNewLevelsPerDay;
    ANTI_CHEAT.maxNewLevelsPerDay = 2;
    try {
      assert.equal((await winLevel(ctx.app, p, 1)).status, 200);
      assert.equal((await winLevel(ctx.app, p, 2)).status, 200);
      const capped = await winLevel(ctx.app, p, 3);
      assert.equal(capped.status, 429);
      assert.equal(capped.body.errors[0].code, 'DAILY_PROGRESS_CAP');
    } finally {
      ANTI_CHEAT.maxNewLevelsPerDay = original;
    }
  });

  test('repeated cheating strikes remove the player from leaderboards', async () => {
    const p = await guest(ctx.app);
    const original = env.ANTI_CHEAT_STRIKE_LIMIT;
    env.ANTI_CHEAT_STRIKE_LIMIT = 2;
    try {
      assert.equal((await winLevel(ctx.app, p, 1, 3)).status, 200);
      let lb = await request(ctx.app).get('/api/v1/leaderboard?type=global&limit=100').set(p.auth);
      assert.ok(lb.body.data.entries.some((e) => e.userId === p.userId));

      for (let i = 0; i < 2; i += 1) {
        const s = await request(ctx.app).post('/api/v1/levels/2/start').set(p.auth);
        const r = await request(ctx.app)
          .post('/api/v1/levels/2/complete')
          .set(p.auth)
          .send({ sessionId: s.body.data.sessionId, stars: 3, durationSec: 1 });
        assert.equal(r.body.errors[0].code, 'COMPLETION_TOO_FAST');
      }
      const prog = await PlayerProgress.findOne({ userId: p.userId });
      assert.equal(prog.leaderboardBanned, true);
      lb = await request(ctx.app).get('/api/v1/leaderboard?type=global&limit=100').set(p.auth);
      assert.ok(!lb.body.data.entries.some((e) => e.userId === p.userId));
    } finally {
      env.ANTI_CHEAT_STRIKE_LIMIT = original;
    }
  });

  test('wallet: boosters, no negative balances, immutable ledger, revive, themes, unlocks', async () => {
    const p = await guest(ctx.app);
    const use = await request(ctx.app).post('/api/v1/boosters/use').set(p.auth).send({ boosterType: 'drill' });
    assert.equal(use.status, 200);
    assert.equal(use.body.data.wallet.drills, 1);

    const acq = await request(ctx.app).post('/api/v1/boosters/acquire').set(p.auth).send({ boosterType: 'drill', method: 'coins' });
    assert.equal(acq.status, 200);
    assert.equal(acq.body.data.wallet.coins, 0);

    const broke = await request(ctx.app).post('/api/v1/game/revive').set(p.auth).send({ levelNumber: 1, method: 'coins' });
    assert.equal(broke.status, 400);
    assert.equal(broke.body.errors[0].code, 'INSUFFICIENT_FUNDS');
    assert.equal((await PlayerWallet.findOne({ userId: p.userId })).coins, 0);

    for (let i = 0; i < 2; i += 1) await request(ctx.app).post('/api/v1/boosters/use').set(p.auth).send({ boosterType: 'broom' });
    const noBroom = await request(ctx.app).post('/api/v1/boosters/use').set(p.auth).send({ boosterType: 'broom' });
    assert.equal(noBroom.status, 400);
    assert.equal((await PlayerWallet.findOne({ userId: p.userId })).brooms, 0);

    const adRevive = await request(ctx.app).post('/api/v1/game/revive').set(p.auth).send({ levelNumber: 1, method: 'ad', adRewardToken: 'mock_ad_revive_a1' });
    assert.equal(adRevive.status, 200);

    // Ledger rows are append-only and unique per idempotency key
    const rows = await WalletTransaction.find({ userId: p.userId }).lean();
    assert.ok(rows.length >= 4);
    assert.equal(new Set(rows.map((r) => r.idempotencyKey)).size, rows.length);

    // Theme/level/tier purchases need coins and are server-priced
    const poor = await request(ctx.app).post('/api/v1/themes/unlock').set(p.auth).send({ themeId: 'midnight_slate', method: 'coins' });
    assert.equal(poor.status, 400);
    const tier = await request(ctx.app).post('/api/v1/unlocks/tier').set(p.auth).send({ tierId: 'legend', method: 'coins' });
    assert.equal(tier.status, 400);
    const unlocks = await PlayerUnlock.findOne({ userId: p.userId }).lean();
    assert.deepEqual(unlocks.unlockedTiers, ['beginner']);
  });

  test('double reward: once per win, ad token single-use, none for zero-coin replays', async () => {
    const p = await guest(ctx.app);
    const win = await winLevel(ctx.app, p, 1, 3);
    const sid = win.body.data.sessionId;
    const dbl = await request(ctx.app).post('/api/v1/levels/1/double-reward').set(p.auth).send({ sessionId: sid, adRewardToken: 'mock_ad_double_1' });
    assert.equal(dbl.status, 200);
    assert.equal(dbl.body.data.wallet.coins, 100 + 50 + 50);
    const again = await request(ctx.app).post('/api/v1/levels/1/double-reward').set(p.auth).send({ sessionId: sid, adRewardToken: 'mock_ad_double_2' });
    assert.equal(again.status, 409);

    const replay = await winLevel(ctx.app, p, 1, 3);
    const none = await request(ctx.app).post('/api/v1/levels/1/double-reward').set(p.auth).send({ sessionId: replay.body.data.sessionId, adRewardToken: 'mock_ad_double_3' });
    assert.equal(none.status, 400);
    assert.equal(none.body.errors[0].code, 'NO_REWARD_TO_DOUBLE');
  });

  test('daily reward: server UTC claim, duplicate claim rejected, concurrent claims credit once', async () => {
    const p = await guest(ctx.app);
    const st = await request(ctx.app).get('/api/v1/daily-rewards/status').set(p.auth);
    assert.equal(st.body.data.canClaim, true);
    assert.equal(st.body.data.currentDay, 1);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => request(ctx.app).post('/api/v1/daily-rewards/claim').set(p.auth))
    );
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));
    assert.equal((await PlayerWallet.findOne({ userId: p.userId })).coins, 150);

    const dup = await request(ctx.app).post('/api/v1/daily-rewards/claim').set(p.auth);
    assert.equal(dup.status, 409);
  });
});
