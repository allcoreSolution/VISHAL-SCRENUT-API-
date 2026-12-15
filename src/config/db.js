const mongoose = require('mongoose');
const env = require('./env');
const logger = require('../utils/logger');

const TRANSACTION_TOPOLOGIES = new Set([
  'ReplicaSetWithPrimary',
  'ReplicaSetNoPrimary',
  'Sharded',
  'LoadBalanced',
]);

const TRANSACTION_OPTIONS = {
  readPreference: 'primary',
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
};

const PING_TIMEOUT_MS = 2500;
const NAMESPACE_EXISTS_CODE = 48;

let transactionsSupported = false;
let connectPromise = null;
let listenersRegistered = false;

function registerConnectionListeners() {
  if (listenersRegistered) return;
  listenersRegistered = true;

  mongoose.connection.on('error', (err) => {
    logger.error({ err: err.message }, 'MongoDB connection error');
  });
  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });
  mongoose.connection.on('reconnected', () => {
    logger.info('MongoDB reconnected');
  });
}

async function detectTransactionSupport() {
  const client = typeof mongoose.connection.getClient === 'function' ? mongoose.connection.getClient() : null;
  const topologyType = client && client.topology && client.topology.description
    ? client.topology.description.type
    : null;

  if (topologyType && TRANSACTION_TOPOLOGIES.has(topologyType)) {
    logger.debug({ topologyType }, 'MongoDB transaction support detected from topology');
    return true;
  }

  const db = mongoose.connection.db;
  if (!db) return false;

  const commands = [
    () => db.command({ hello: 1 }),
    () => db.admin().command({ hello: 1 }),
  ];

  let lastErr = null;
  for (const runHello of commands) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const hello = await runHello();
      const supported = Boolean(hello.setName || hello.msg === 'isdbgrid');
      logger.debug(
        {
          topologyType,
          setName: hello.setName || null,
          msg: hello.msg || null,
          isWritablePrimary: Boolean(hello.isWritablePrimary),
          transactionsSupported: supported,
        },
        'MongoDB transaction support checked via hello command'
      );
      return supported;
    } catch (err) {
      lastErr = err;
    }
  }

  logger.warn(
    { topologyType, err: lastErr ? lastErr.message : 'unknown error' },
    'Failed to verify MongoDB replica set support via hello command'
  );
  return false;
}

async function ensureCollectionsAndIndexes() {
  // Collections and unique indexes must exist before serving traffic or running multi-document
  // transactions: duplicate-protection for purchase tokens, ad tokens, and ledger keys relies on them.
  const models = require('../models');
  await Promise.all(
    Object.values(models).map(async (Model) => {
      try {
        await Model.createCollection();
      } catch (err) {
        if (!err || err.code !== NAMESPACE_EXISTS_CODE) {
          logger.error(
            { model: Model.modelName, code: err && err.code, err: err && err.message },
            'Failed to create MongoDB collection'
          );
          throw err;
        }
      }

      try {
        await Model.createIndexes();
      } catch (err) {
        logger.error(
          { model: Model.modelName, code: err && err.code, err: err && err.message },
          'Failed to create MongoDB indexes'
        );
        throw err;
      }
    })
  );
}

async function performConnect(uri) {
  mongoose.set('strictQuery', true);
  registerConnectionListeners();

  await mongoose.connect(uri, {
    maxPoolSize: env.MONGO_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    autoIndex: false,
  });

  transactionsSupported = await detectTransactionSupport();

  if (!transactionsSupported && env.REQUIRE_TRANSACTIONS) {
    await mongoose.disconnect().catch(() => {});
    throw new Error(
      'MongoDB deployment does not support transactions (replica set / Atlas required). ' +
        'Ensure .env points to your MongoDB Atlas URI, or set ALLOW_STANDALONE_MONGO=true for local development only.'
    );
  }

  await ensureCollectionsAndIndexes();
  return mongoose.connection;
}

async function connectDB(uri = env.MONGODB_URI) {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  connectPromise = performConnect(uri).finally(() => {
    connectPromise = null;
  });

  return connectPromise;
}

async function disconnectDB() {
  connectPromise = null;
  transactionsSupported = false;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

function getDbStatus() {
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };
  return {
    state: states[mongoose.connection.readyState] || 'unknown',
    connected: mongoose.connection.readyState === 1,
    transactionsSupported,
    dbName: mongoose.connection.name || null,
  };
}

async function pingDb() {
  if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) return false;
  try {
    await mongoose.connection.db.command({ ping: 1 }, { maxTimeMS: PING_TIMEOUT_MS });
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * Runs an async callback inside a MongoDB ACID transaction when supported
 * (MongoDB Atlas replica sets & MongoMemoryReplSet). Falls back gracefully
 * to a null session only if a standalone dev instance is used.
 */
async function runInTransaction(workFn) {
  if (!transactionsSupported) {
    if (env.REQUIRE_TRANSACTIONS) {
      throw new Error('Transactions are required but not supported by this MongoDB deployment');
    }
    return workFn(null);
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await workFn(session);
    }, TRANSACTION_OPTIONS);
    return result;
  } catch (err) {
    // Standalone MongoDB fallback is a development-only escape hatch (never in production/test)
    if (
      !env.REQUIRE_TRANSACTIONS &&
      err &&
      (err.code === 20 ||
        String(err.message || '').includes('Transaction numbers are only allowed on a replica set'))
    ) {
      logger.warn('MongoDB rejected transaction on standalone deployment; falling back to non-transactional mode (dev only)');
      transactionsSupported = false;
      return workFn(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  connectDB,
  disconnectDB,
  getDbStatus,
  pingDb,
  runInTransaction,
};
