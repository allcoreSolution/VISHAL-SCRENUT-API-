const Redis = require('ioredis');
const env = require('./env');

class InMemoryRedisFallback {
  constructor() {
    this.kv = new Map();
    this.zsets = new Map();
    this.isFallback = true;
  }

  _cleanExpired(key) {
    const entry = this.kv.get(key);
    if (entry && entry.expiresAt && entry.expiresAt <= Date.now()) {
      this.kv.delete(key);
      return null;
    }
    return entry || null;
  }

  async get(key) {
    const entry = this._cleanExpired(key);
    return entry ? entry.value : null;
  }

  async set(key, value, mode, ttlSeconds) {
    const expiresAt = mode === 'EX' && ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
    this.kv.set(key, { value: String(value), expiresAt });
    return 'OK';
  }

  async del(key) {
    this.kv.delete(key);
    this.zsets.delete(key);
    return 1;
  }

  async zadd(key, score, member) {
    if (!this.zsets.has(key)) this.zsets.set(key, new Map());
    this.zsets.get(key).set(String(member), Number(score));
    return 1;
  }

  async zrem(key, member) {
    const set = this.zsets.get(key);
    if (!set) return 0;
    return set.delete(String(member)) ? 1 : 0;
  }

  async zrevrange(key, start, stop, withScores) {
    const set = this.zsets.get(key);
    if (!set) return [];
    const sorted = Array.from(set.entries()).sort((a, b) => b[1] - a[1]);
    const end = stop < 0 ? sorted.length + stop + 1 : stop + 1;
    const sliced = sorted.slice(start, end);
    if (withScores === 'WITHSCORES') {
      const flat = [];
      for (const [m, s] of sliced) {
        flat.push(m, String(s));
      }
      return flat;
    }
    return sliced.map(([m]) => m);
  }

  async zrevrank(key, member) {
    const set = this.zsets.get(key);
    if (!set || !set.has(String(member))) return null;
    const sorted = Array.from(set.entries()).sort((a, b) => b[1] - a[1]);
    return sorted.findIndex(([m]) => m === String(member));
  }

  async zscore(key, member) {
    const set = this.zsets.get(key);
    if (!set || !set.has(String(member))) return null;
    return String(set.get(String(member)));
  }

  async zcard(key) {
    const set = this.zsets.get(key);
    return set ? set.size : 0;
  }

  async ping() {
    return 'PONG';
  }

  async quit() {
    return 'OK';
  }
}

let activeClient = new InMemoryRedisFallback();
let realRedisClient = null;
let redisConnected = false;

async function initRedis() {
  if (!env.REDIS_URL || env.NODE_ENV === 'test') {
    activeClient = new InMemoryRedisFallback();
    redisConnected = false;
    return activeClient;
  }

  try {
    const client = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
      lazyConnect: true,
      retryStrategy(times) {
        if (times > 3) return null;
        return Math.min(times * 200, 1000);
      },
    });

    client.on('error', () => {
      if (redisConnected) {
        redisConnected = false;
      }
    });

    client.on('ready', () => {
      redisConnected = true;
      activeClient = client;
    });

    await client.connect();
    await client.ping();
    realRedisClient = client;
    redisConnected = true;
    activeClient = client;
    return activeClient;
  } catch (err) {
    if (env.NODE_ENV === 'production') {
      throw new Error(`Redis is required in production but unavailable: ${err.message}`);
    }
    console.warn(`[Redis] Unavailable (${err.message}); using in-memory fallback.`);
    redisConnected = false;
    activeClient = new InMemoryRedisFallback();
    return activeClient;
  }
}

function getRedis() {
  return activeClient;
}

function getRealRedisClient() {
  return redisConnected ? realRedisClient : null;
}

function isRedisConnected() {
  return redisConnected;
}

function resetFallbackRedis() {
  activeClient = new InMemoryRedisFallback();
  redisConnected = false;
}

async function closeRedis() {
  if (realRedisClient) {
    try {
      await realRedisClient.quit();
    } catch (_) {
      // ignore disconnect errors on shutdown
    }
    realRedisClient = null;
  }
  redisConnected = false;
}

module.exports = {
  initRedis,
  getRedis,
  isRedisConnected,
  getRealRedisClient,
  resetFallbackRedis,
  closeRedis,
};
