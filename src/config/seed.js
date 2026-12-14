const { connectDB, disconnectDB } = require('./db');
const { DEFAULT_SHOP_CATALOG, DEFAULT_REMOTE_CONFIG } = require('./economy');
const { ShopCatalogItem, RemoteConfig } = require('../models');

async function seedDatabase({ silent = false } = {}) {
  for (const item of DEFAULT_SHOP_CATALOG) {
    await ShopCatalogItem.findOneAndUpdate(
      { productId: item.productId },
      { $set: item },
      { upsert: true, returnDocument: 'after' }
    );
  }

  for (const [key, value] of Object.entries(DEFAULT_REMOTE_CONFIG)) {
    await RemoteConfig.findOneAndUpdate(
      { key },
      { $set: { key, value } },
      { upsert: true, returnDocument: 'after' }
    );
  }

  if (!silent) {
    console.log(
      `[Seed] Upserted ${DEFAULT_SHOP_CATALOG.length} shop SKUs and ${Object.keys(DEFAULT_REMOTE_CONFIG).length} remote config keys.`
    );
  }
}

if (require.main === module) {
  connectDB()
    .then(() => seedDatabase())
    .then(() => disconnectDB())
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Seed] Failed:', err);
      process.exit(1);
    });
}

module.exports = { seedDatabase };
