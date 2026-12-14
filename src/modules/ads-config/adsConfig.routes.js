const express = require('express');
const { ssvLimiter } = require('../../middlewares/rateLimit');
const controller = require('./adsConfig.controller');

const adsRouter = express.Router();

// 22. GET /api/v1/ads/ssv-callback
adsRouter.get('/ssv-callback', ssvLimiter, controller.getAdMobSsvCallback);

const configRouter = express.Router();

// 23. GET /api/v1/config/bootstrap
configRouter.get('/bootstrap', controller.getBootstrap);

module.exports = {
  adsRouter,
  configRouter,
};
