const mongoose = require('mongoose');
const env = require('./env');

let transactionsSupported = true;

async function connectDB(uri = env.MONGODB_URI) {
  mongoose.set('strictQuery', true);

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  await mongoose.connect(uri, {
    maxPoolSize: env.MONGO_MAX_POOL_SIZE,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
  });

  // Detect replica set support (MongoDB Atlas M0/M2/M5/M10+ always uses replica sets)
  try {
    const admin = mongoose.connection.db.admin();
    const hello = await admin.command({ hello: 1 });
    transactionsSupported = Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch (_) {
    transactionsSupported = false;
  }

  if (!transactionsSupported && env.REQUIRE_TRANSACTIONS) {
    await mongoose.disconnect().catch(() => {});
    throw new Error(
      'MongoDB deployment does not support transactions (replica set / Atlas required). ' +
        'Set ALLOW_STANDALONE_MONGO=true for local development only.'
    );
  }

  // Ensure all registered Mongoose collections exist before multi-document transactions run
  const models = require('../models');
  // Collections and (unique) indexes must exist before serving traffic: duplicate-protection
  // for purchase tokens, ad tokens, ledger keys etc. relies on them.
  await Promise.all(
    Object.values(models).map(async (Model) => {
      await Model.createCollection().catch(() => {});
      await Model.init().catch(() => {});
    })
  );

  return mongoose.connection;
}

async function disconnectDB() {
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
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await mongoose.connection.db.admin().ping();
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
    });
    return result;
  } catch (err) {
    // Standalone MongoDB fallback is a development-only escape hatch (never in production/test)
    if (
      !env.REQUIRE_TRANSACTIONS &&
      err &&
      (err.code === 20 ||
        String(err.message || '').includes('Transaction numbers are only allowed on a replica set'))
    ) {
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
