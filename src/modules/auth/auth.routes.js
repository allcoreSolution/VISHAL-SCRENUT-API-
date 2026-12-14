const express = require('express');
const { validate } = require('../../middlewares/validate');
const { requireAuth } = require('../../middlewares/auth');
const { authLimiter } = require('../../middlewares/rateLimit');
const { guestAuthSchema, googleAuthSchema, refreshTokenSchema } = require('./auth.validator');
const controller = require('./auth.controller');

const authRouter = express.Router();

// 1. POST /api/v1/auth/guest
authRouter.post('/guest', authLimiter, validate({ body: guestAuthSchema }), controller.postGuest);

// 2. POST /api/v1/auth/google
authRouter.post('/google', authLimiter, validate({ body: googleAuthSchema }), controller.postGoogle);

// 3. POST /api/v1/auth/refresh
authRouter.post('/refresh', authLimiter, validate({ body: refreshTokenSchema }), controller.postRefresh);

const accountRouter = express.Router();

// 4. DELETE /api/v1/account (Play Store mandatory account deletion)
accountRouter.delete('/', requireAuth, controller.deleteAccount);

module.exports = {
  authRouter,
  accountRouter,
};
