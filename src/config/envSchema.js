const { z } = require('zod');

/**
 * Pure environment builder. It never touches process.exit so it can be unit tested.
 * Production is fail-closed: every secret/credential must be supplied explicitly and
 * insecure development switches (mock IAP, mock ads, dev Google tokens) are rejected.
 */
const PLACEHOLDER = /(replace|change[-_]?me|changeme|example|placeholder|dev-osn|your[-_]|<[^>]*>|test-admin)/i;

const boolish = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((v) => {
    if (v === undefined || v === '') return undefined;
    if (typeof v === 'boolean') return v;
    return ['true', '1', 'yes'].includes(v.trim().toLowerCase());
  });

const str = z
  .string()
  .optional()
  .transform((v) => (v === undefined ? '' : v.trim()));

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CORS_ORIGIN: str,
  MONGODB_URI: str,
  MONGO_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(500).default(20),
  REDIS_URL: str,
  JWT_ACCESS_SECRET: str,
  JWT_REFRESH_SECRET: str,
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_DAYS: z.coerce.number().int().positive().default(30),
  REFRESH_REUSE_GRACE_SEC: z.coerce.number().int().min(0).max(120).default(10),
  ADMIN_API_KEY: str,
  ADMIN_API_KEYS: str,
  ADMIN_MAX_COIN_GRANT: z.coerce.number().int().positive().default(10000),
  ADMIN_MAX_BOOSTER_GRANT: z.coerce.number().int().positive().default(50),
  GOOGLE_CLIENT_IDS: str,
  GOOGLE_PLAY_PACKAGE_NAME: z.string().default('com.allcoresolution.onscrewnuts'),
  GOOGLE_SERVICE_ACCOUNT_KEY_PATH: str,
  GOOGLE_SERVICE_ACCOUNT_JSON: str,
  ALLOW_MOCK_IAP: boolish,
  ALLOW_MOCK_AD_TOKENS: boolish,
  ALLOW_DEV_GOOGLE_TOKENS: boolish,
  ALLOW_STANDALONE_MONGO: boolish,
  ADMOB_SSV_KEYS_URL: z.string().url().default('https://www.gstatic.com/admob/reward/verifier-keys.json'),
  ADMOB_AD_UNIT_IDS: str,
  AD_TOKEN_TTL_MIN: z.coerce.number().int().min(1).max(240).default(30),
  AD_TOKEN_WAIT_MS: z.coerce.number().int().min(0).max(10000).optional(),
  IAP_REQUIRE_ACCOUNT_BINDING: boolish,
  IAP_ACCOUNT_SALT: str,
  IAP_REFUND_CLAWBACK: boolish,
  RTDN_PUSH_AUDIENCE: str,
  RTDN_PUSH_SERVICE_ACCOUNT: str,
  PLAY_INTEGRITY_ENFORCE: boolish,
  ANTI_CHEAT_STRIKE_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  LOG_LEVEL: str,
});

const DEV_DEFAULTS = {
  JWT_ACCESS_SECRET: 'dev-osn-access-secret-change-in-prod-1234',
  JWT_REFRESH_SECRET: 'dev-osn-refresh-secret-change-in-prod-5678',
  ADMIN_API_KEY: '',
  IAP_ACCOUNT_SALT: 'dev-osn-iap-salt-change-in-prod',
  MONGODB_URI: 'mongodb://127.0.0.1:27017/onscrewnuts',
};

function parseAdminKeys(raw, legacy) {
  const map = new Map();
  for (const part of (raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
  }
  if (legacy) map.set('legacy-admin', legacy);
  return map;
}

class EnvValidationError extends Error {
  constructor(issues) {
    super(`Invalid environment configuration:\n - ${issues.join('\n - ')}`);
    this.issues = issues;
  }
}

function buildEnv(source = process.env) {
  const parsed = rawSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new EnvValidationError(issues);
  }

  const env = { ...parsed.data };
  const isProd = env.NODE_ENV === 'production';
  const isTest = env.NODE_ENV === 'test';
  const issues = [];

  if (!isProd) {
    for (const [k, v] of Object.entries(DEV_DEFAULTS)) {
      if (!env[k]) env[k] = v;
    }
  }

  env.ALLOW_MOCK_IAP = Boolean(env.ALLOW_MOCK_IAP);
  env.ALLOW_MOCK_AD_TOKENS = Boolean(env.ALLOW_MOCK_AD_TOKENS);
  env.ALLOW_DEV_GOOGLE_TOKENS = Boolean(env.ALLOW_DEV_GOOGLE_TOKENS);
  env.ALLOW_STANDALONE_MONGO = Boolean(env.ALLOW_STANDALONE_MONGO);
  env.PLAY_INTEGRITY_ENFORCE = Boolean(env.PLAY_INTEGRITY_ENFORCE);
  env.IAP_REFUND_CLAWBACK = env.IAP_REFUND_CLAWBACK === undefined ? true : env.IAP_REFUND_CLAWBACK;
  env.IAP_REQUIRE_ACCOUNT_BINDING =
    env.IAP_REQUIRE_ACCOUNT_BINDING === undefined ? isProd : env.IAP_REQUIRE_ACCOUNT_BINDING;
  env.REQUIRE_TRANSACTIONS = isProd ? true : !env.ALLOW_STANDALONE_MONGO;
  if (env.AD_TOKEN_WAIT_MS === undefined) env.AD_TOKEN_WAIT_MS = isTest ? 0 : 2500;
  if (!env.LOG_LEVEL) env.LOG_LEVEL = isTest ? 'silent' : isProd ? 'info' : 'debug';

  if (!/^mongodb(\+srv)?:\/\//.test(env.MONGODB_URI)) {
    issues.push('MONGODB_URI must start with mongodb:// or mongodb+srv://');
  }
  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET === env.JWT_REFRESH_SECRET) {
    issues.push('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }

  if (isProd) {
    if (PLACEHOLDER.test(env.MONGODB_URI) || /(127\.0\.0\.1|localhost)/.test(env.MONGODB_URI)) {
      issues.push('MONGODB_URI must be a real remote cluster (Atlas) URI in production');
    }
    for (const name of ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'IAP_ACCOUNT_SALT']) {
      const v = env[name];
      if (!v) issues.push(`${name} is required in production`);
      else if (v.length < 32) issues.push(`${name} must be at least 32 characters in production`);
      else if (PLACEHOLDER.test(v)) issues.push(`${name} looks like a placeholder value`);
    }
    if (!env.GOOGLE_CLIENT_IDS) issues.push('GOOGLE_CLIENT_IDS is required in production');
    if (!env.GOOGLE_SERVICE_ACCOUNT_JSON && !env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH) {
      issues.push('GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_KEY_PATH is required in production');
    }
    if (!env.REDIS_URL) issues.push('REDIS_URL is required in production (rate limits, leaderboard, cache)');
    if (env.CORS_ORIGIN === '*') {
      issues.push("CORS_ORIGIN must not be '*' in production (use an explicit list, or leave empty for mobile-only)");
    }
    for (const flag of ['ALLOW_MOCK_IAP', 'ALLOW_MOCK_AD_TOKENS', 'ALLOW_DEV_GOOGLE_TOKENS', 'ALLOW_STANDALONE_MONGO']) {
      if (env[flag]) issues.push(`${flag} must not be enabled in production`);
    }
    if (!env.IAP_REQUIRE_ACCOUNT_BINDING) {
      issues.push('IAP_REQUIRE_ACCOUNT_BINDING must stay enabled in production');
    }
    if (!env.RTDN_PUSH_AUDIENCE || !env.RTDN_PUSH_SERVICE_ACCOUNT) {
      issues.push('RTDN_PUSH_AUDIENCE and RTDN_PUSH_SERVICE_ACCOUNT are required in production (refund handling)');
    }
    if (!env.ADMOB_AD_UNIT_IDS) {
      issues.push('ADMOB_AD_UNIT_IDS (rewarded ad unit allowlist) is required in production');
    }
  }

  env.adminKeys = parseAdminKeys(env.ADMIN_API_KEYS, env.ADMIN_API_KEY);
  for (const [name, key] of env.adminKeys.entries()) {
    if (isProd && (key.length < 32 || PLACEHOLDER.test(key))) {
      issues.push(`Admin API key '${name}' must be at least 32 chars and not a placeholder`);
    }
  }

  if (issues.length > 0) throw new EnvValidationError(issues);

  env.googleClientIds = env.GOOGLE_CLIENT_IDS
    ? env.GOOGLE_CLIENT_IDS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  env.admobAdUnitIds = env.ADMOB_AD_UNIT_IDS
    ? env.ADMOB_AD_UNIT_IDS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  return env;
}

module.exports = { buildEnv, EnvValidationError };
