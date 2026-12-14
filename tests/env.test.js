process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEnv, EnvValidationError } = require('../src/config/envSchema');

const GOOD_PROD = {
  NODE_ENV: 'production',
  MONGODB_URI: 'mongodb+srv://svc:pw@cluster0.abcde.mongodb.net/onscrewnuts?retryWrites=true&w=majority',
  JWT_ACCESS_SECRET: 'a8f3k2n5q9w1e7r4t6y0u2i8o3p5l1z7',
  JWT_REFRESH_SECRET: 'z9x8c7v6b5n4m3a2s1d0f9g8h7j6k5l4',
  IAP_ACCOUNT_SALT: 'q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6',
  GOOGLE_CLIENT_IDS: '123.apps.googleusercontent.com',
  GOOGLE_SERVICE_ACCOUNT_JSON: '{"type":"service_account"}',
  REDIS_URL: 'rediss://default:pw@redis.example.net:6379',
  CORS_ORIGIN: '',
  RTDN_PUSH_AUDIENCE: 'https://api.game.net/api/v1/iap/rtdn',
  RTDN_PUSH_SERVICE_ACCOUNT: 'pubsub@proj.iam.gserviceaccount.com',
  ADMOB_AD_UNIT_IDS: '1234567890',
  ADMIN_API_KEYS: 'alice=Zk3pQ9vL2xW7mN4bR8tY1cH6jD5sF0gA',
};

function issues(overrides) {
  try { buildEnv({ ...GOOD_PROD, ...overrides }); return []; }
  catch (e) { assert.ok(e instanceof EnvValidationError); return e.issues; }
}

test('a complete production config is accepted and fail-safe defaults apply', () => {
  const env = buildEnv(GOOD_PROD);
  assert.equal(env.REQUIRE_TRANSACTIONS, true);
  assert.equal(env.IAP_REQUIRE_ACCOUNT_BINDING, true);
  assert.equal(env.ALLOW_MOCK_IAP, false);
  assert.equal(env.adminKeys.get('alice'), GOOD_PROD.ADMIN_API_KEYS.split('=')[1]);
});

test('production refuses missing/weak/placeholder secrets (no insecure defaults)', () => {
  assert.ok(issues({ JWT_ACCESS_SECRET: undefined }).some((i) => i.includes('JWT_ACCESS_SECRET')));
  assert.ok(issues({ JWT_ACCESS_SECRET: 'short' }).some((i) => i.includes('32 characters')));
  assert.ok(issues({ JWT_REFRESH_SECRET: 'replace-with-strong-32-char-refresh-secret' }).some((i) => i.includes('placeholder')));
  assert.ok(issues({ JWT_REFRESH_SECRET: GOOD_PROD.JWT_ACCESS_SECRET }).some((i) => i.includes('different')));
  assert.ok(issues({ MONGODB_URI: undefined }).length > 0);
  assert.ok(issues({ MONGODB_URI: 'mongodb://127.0.0.1:27017/x' }).some((i) => i.includes('remote cluster')));
  assert.ok(issues({ ADMIN_API_KEYS: 'alice=short' }).some((i) => i.includes('Admin API key')));
});

test('production refuses every dev/mock switch and wildcard CORS', () => {
  for (const flag of ['ALLOW_MOCK_IAP', 'ALLOW_MOCK_AD_TOKENS', 'ALLOW_DEV_GOOGLE_TOKENS', 'ALLOW_STANDALONE_MONGO']) {
    assert.ok(issues({ [flag]: 'true' }).some((i) => i.includes(flag)), flag);
  }
  assert.ok(issues({ CORS_ORIGIN: '*' }).some((i) => i.includes('CORS_ORIGIN')));
  assert.ok(issues({ REDIS_URL: '' }).some((i) => i.includes('REDIS_URL')));
  assert.ok(issues({ IAP_REQUIRE_ACCOUNT_BINDING: 'false' }).some((i) => i.includes('BINDING')));
  assert.ok(issues({ RTDN_PUSH_AUDIENCE: '' }).some((i) => i.includes('RTDN')));
});

test('development keeps convenient defaults but mocks stay OFF unless enabled', () => {
  const env = buildEnv({ NODE_ENV: 'development' });
  assert.equal(env.ALLOW_MOCK_IAP, false);
  assert.equal(env.ALLOW_DEV_GOOGLE_TOKENS, false);
  assert.ok(env.JWT_ACCESS_SECRET);
  assert.equal(env.REQUIRE_TRANSACTIONS, true);
  assert.equal(buildEnv({ NODE_ENV: 'development', ALLOW_STANDALONE_MONGO: 'true' }).REQUIRE_TRANSACTIONS, false);
});
