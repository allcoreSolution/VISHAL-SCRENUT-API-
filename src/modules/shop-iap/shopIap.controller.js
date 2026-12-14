const { ok } = require('../../utils/response');
const shopIapService = require('./shopIap.service');
const rtdnService = require('./rtdn.service');

async function getCatalog(_req, res) {
  const catalog = await shopIapService.getShopCatalog();
  return ok(res, catalog, 200, 'Shop catalog fetched');
}

async function postVerifyGoogle(req, res) {
  const result = await shopIapService.verifyGooglePurchase(req.user._id, req.validatedBody);
  return ok(res, result, 200, 'Google Play purchase verified and credited');
}

async function postRestore(req, res) {
  const result = await shopIapService.restorePurchases(req.user._id, req.validatedBody);
  return ok(res, result, 200, 'Purchases restored');
}

async function postRtdn(req, res) {
  const result = await rtdnService.handlePlayNotification(req.body, req.headers.authorization);
  return ok(res, result, 200, 'RTDN processed');
}

module.exports = {
  postRtdn,
  getCatalog,
  postVerifyGoogle,
  postRestore,
};
