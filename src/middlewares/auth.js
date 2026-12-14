const crypto = require('crypto');
const mongoose = require('mongoose');
const env = require('../config/env');
const { User } = require('../models');
const { verifyAccessToken } = require('../utils/jwt');
const { UnauthorizedError, ForbiddenError } = require('../utils/errors');
const logger = require('../utils/logger');

async function requireAuth(req, _res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing or invalid Authorization header', 'MISSING_TOKEN');
  }

  const token = authHeader.slice(7).trim();
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (_err) {
    throw new UnauthorizedError('Access token expired or invalid', 'INVALID_TOKEN');
  }

  if (!payload.sub || !mongoose.isValidObjectId(payload.sub)) {
    throw new UnauthorizedError('Invalid token subject', 'INVALID_TOKEN');
  }

  const user = await User.findById(payload.sub)
    .select('_id role displayName googleId guestDeviceId')
    .lean();

  if (!user) {
    throw new UnauthorizedError('Account no longer exists', 'ACCOUNT_NOT_FOUND');
  }

  req.user = {
    id: String(user._id),
    _id: user._id,
    role: user.role,
    displayName: user.displayName,
    googleId: user.googleId,
    guestDeviceId: user.guestDeviceId,
  };
  next();
}

function digest(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest();
}

function timingSafeEquals(a, b) {
  return crypto.timingSafeEqual(digest(a), digest(b));
}

/** Resolves a presented admin API key to its named admin identity (constant time). */
function resolveAdminKey(presented) {
  if (!presented) return null;
  let match = null;
  for (const [name, key] of env.adminKeys.entries()) {
    if (timingSafeEquals(presented, key)) match = name;
  }
  return match;
}

async function requireAdmin(req, res, next) {
  const adminKey = req.headers['x-admin-api-key'];
  if (adminKey) {
    const name = resolveAdminKey(adminKey);
    if (name) {
      req.admin = { id: name, via: 'api_key', ip: req.ip };
      return next();
    }
    logger.warn({ ip: req.ip }, 'Rejected admin request with invalid API key');
    throw new UnauthorizedError('Valid Admin API key or admin JWT required', 'ADMIN_UNAUTHORIZED');
  }

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    await requireAuth(req, res, () => {});
    if (req.user && req.user.role === 'admin') {
      req.admin = { id: `user:${req.user.id}`, via: 'jwt', ip: req.ip };
      return next();
    }
    throw new ForbiddenError('Admin privileges required', 'ADMIN_REQUIRED');
  }

  throw new UnauthorizedError('Valid Admin API key or admin JWT required', 'ADMIN_UNAUTHORIZED');
}

module.exports = {
  requireAuth,
  requireAdmin,
};
