const express = require('express');
const { requireAuth } = require('../../middlewares/auth');
const { idempotent } = require('../../middlewares/idempotency');
const controller = require('./dailyRewards.controller');

const router = express.Router();

// 17. GET /api/v1/daily-rewards/status
router.get('/status', requireAuth, controller.getStatus);

// 18. POST /api/v1/daily-rewards/claim
router.post('/claim', requireAuth, idempotent('daily_reward_claim'), controller.postClaim);

module.exports = router;
