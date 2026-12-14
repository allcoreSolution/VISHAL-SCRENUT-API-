process.env.NODE_ENV = 'test';
process.env.ALLOW_MOCK_IAP = 'true';
process.env.ALLOW_MOCK_AD_TOKENS = 'true';
process.env.ALLOW_DEV_GOOGLE_TOKENS = 'true';
process.env.ADMIN_API_KEYS = 'alice=alice-admin-key-00000000000000000,bob=bob-admin-key-0000000000000000000';
delete process.env.ADMIN_API_KEY;

const crypto = require('node:crypto');
const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { connectDB, disconnectDB } = require('../../src/config/db');
const { seedDatabase } = require('../../src/config/seed');
const { resetFallbackRedis } = require('../../src/config/redis');
const { LevelSession } = require('../../src/models');
const { createApp } = require('../../src/app');

const ALICE = { 'x-admin-api-key': 'alice-admin-key-00000000000000000' };
const BOB = { 'x-admin-api-key': 'bob-admin-key-0000000000000000000' };

async function startTestApp() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connectDB(replSet.getUri('onscrewnuts_test'));
  await seedDatabase({ silent: true });
  resetFallbackRedis();
  const app = createApp();
  return {
    app,
    async stop() {
      await disconnectDB();
      await replSet.stop();
    },
  };
}

let counter = 0;
async function guest(app, deviceId = `device_${Date.now()}_${counter++}_${crypto.randomUUID().slice(0, 6)}`) {
  const res = await request(app).post('/api/v1/auth/guest').send({ deviceId });
  if (res.status !== 201) throw new Error(`guest login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    deviceId,
    userId: res.body.data.user.id,
    deviceSecret: res.body.data.deviceSecret,
    accessToken: res.body.data.tokens.accessToken,
    refreshToken: res.body.data.tokens.refreshToken,
    auth: { Authorization: `Bearer ${res.body.data.tokens.accessToken}` },
  };
}

/** Starts a level and back-dates the server session so the minimum-duration rule is satisfied. */
async function startLevel(app, player, level, ageSec = 120) {
  const res = await request(app).post(`/api/v1/levels/${level}/start`).set(player.auth);
  if (res.status !== 201) throw new Error(`start failed ${res.status} ${JSON.stringify(res.body)}`);
  await LevelSession.updateOne(
    { _id: res.body.data.sessionId },
    { $set: { startedAt: new Date(Date.now() - ageSec * 1000) } }
  );
  return res.body.data.sessionId;
}

async function winLevel(app, player, level, stars = 3, extra = {}) {
  const sessionId = await startLevel(app, player, level);
  return request(app)
    .post(`/api/v1/levels/${level}/complete`)
    .set(player.auth)
    .send({ sessionId, stars, durationSec: 60, ...extra });
}

function toB64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

module.exports = { startTestApp, guest, startLevel, winLevel, toB64Url, request, ALICE, BOB };
