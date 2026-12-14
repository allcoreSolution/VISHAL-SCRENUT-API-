const { ok } = require('../../utils/response');
const adsConfigService = require('./adsConfig.service');

async function getAdMobSsvCallback(req, res) {
  const result = await adsConfigService.handleAdMobSsvCallback(req.originalUrl);
  return ok(res, result, 200, 'AdMob SSV verified');
}

async function getBootstrap(req, res) {
  const result = await adsConfigService.getBootstrapConfig({
    appVersion: req.query.appVersion,
  });
  return ok(res, result, 200, 'Bootstrap configuration fetched');
}

module.exports = {
  getAdMobSsvCallback,
  getBootstrap,
};
