const env = require('./config/env');
const logger = require('./utils/logger');
const { connectDB, disconnectDB, getDbStatus } = require('./config/db');
const { initRedis, closeRedis } = require('./config/redis');
const { createApp } = require('./app');
const { retryPendingAcknowledgements } = require('./modules/shop-iap/shopIap.service');

async function startServer() {
  await connectDB();
  const dbStatus = getDbStatus();
  logger.info({ db: dbStatus.dbName, transactions: dbStatus.transactionsSupported }, 'MongoDB connected');

  await initRedis();

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'OnScrewNuts backend listening');
  });
  server.keepAliveTimeout = 65 * 1000;

  // Retry Google Play acknowledge/consume for purchases that were credited but not yet acknowledged.
  const ackTimer = setInterval(() => {
    retryPendingAcknowledgements().catch((err) => logger.error({ err: err.message }, 'Ack retry job failed'));
  }, 5 * 60 * 1000);
  ackTimer.unref();

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    const force = setTimeout(() => process.exit(1), 15000);
    force.unref();
    server.close(async () => {
      clearInterval(ackTimer);
      await closeRedis();
      await disconnectDB().catch(() => {});
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  process.exit(1);
});

startServer().catch((err) => {
  logger.fatal({ err: err.message }, 'Failed to start');
  process.exit(1);
});
