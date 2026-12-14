const { ok } = require('../../utils/response');
const { verifyAccessToken } = require('../../utils/jwt');
const shopIapService = require('../shop-iap/shopIap.service');
const service = require('./engagementAdmin.service');

async function getLeaderboard(req, res) {
  let currentUserId = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decoded = verifyAccessToken(authHeader.slice(7).trim());
      currentUserId = decoded.sub;
    } catch (_) {
      // Optional auth for leaderboard browsing
    }
  }

  const result = await service.getLeaderboard({
    ...req.validatedQuery,
    currentUserId,
  });
  return ok(res, result, 200, 'Leaderboard fetched');
}

async function postAnalyticsEvents(req, res) {
  const result = await service.ingestAnalyticsEvents(req.user._id, req.validatedBody.events);
  return ok(res, result, 202, 'Analytics events accepted');
}

async function getAdminPlayer(req, res) {
  const player = await service.adminLookupPlayer(req.admin.id, req.params.identifier);
  return ok(res, player, 200, 'Player record fetched');
}

async function postAdminGrant(req, res) {
  const result = await service.adminGrantPlayerWallet(
    req.admin.id,
    req.params.userId,
    req.validatedBody
  );
  return ok(res, result, 200, 'Admin wallet adjustment applied');
}

async function getAdminShopCatalog(_req, res) {
  const catalog = await shopIapService.getShopCatalog({ includeInactive: true });
  return ok(res, catalog, 200, 'Admin shop catalog fetched');
}

async function patchAdminShopItem(req, res) {
  const updated = await service.adminUpdateShopItem(
    req.admin.id,
    req.params.productId,
    req.validatedBody
  );
  return ok(res, updated, 200, 'Shop catalog item updated');
}

async function putAdminRemoteConfig(req, res) {
  const updated = await service.adminUpdateRemoteConfig(
    req.admin.id,
    req.params.key,
    req.validatedBody.value
  );
  return ok(res, updated, 200, 'Remote config updated');
}

async function getAdminLevelMetrics(req, res) {
  const metrics = await service.adminGetLevelDifficultyMetrics(req.validatedQuery);
  return ok(res, metrics, 200, 'Level difficulty metrics fetched');
}

module.exports = {
  getLeaderboard,
  postAnalyticsEvents,
  getAdminPlayer,
  postAdminGrant,
  getAdminShopCatalog,
  patchAdminShopItem,
  putAdminRemoteConfig,
  getAdminLevelMetrics,
};
