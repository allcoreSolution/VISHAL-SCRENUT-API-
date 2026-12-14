const { ok } = require('../../utils/response');
const { verifyAccessToken } = require('../../utils/jwt');
const authService = require('./auth.service');

async function postGuest(req, res) {
  const result = await authService.guestLogin(req.validatedBody);
  return ok(
    res,
    result,
    result.isNewUser ? 201 : 200,
    result.isNewUser ? 'Guest account created' : 'Guest login successful'
  );
}

async function postGoogle(req, res) {
  let currentUserId = null;
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    try {
      const decoded = verifyAccessToken(authHeader.slice(7).trim());
      currentUserId = decoded.sub;
    } catch (_) {
      // Optional bearer for linking guest -> Google
    }
  }

  const result = await authService.googleAuth({
    ...req.validatedBody,
    currentUserId,
  });
  return ok(
    res,
    result,
    result.action === 'CREATED_NEW_ACCOUNT' ? 201 : 200,
    'Google authentication successful'
  );
}

async function postRefresh(req, res) {
  const result = await authService.refreshSession(req.validatedBody);
  return ok(res, result, 200, 'Token refreshed successfully');
}

async function deleteAccount(req, res) {
  const result = await authService.deleteAccount(req.user._id);
  return ok(res, result, 200, 'Account permanently deleted');
}

module.exports = {
  postGuest,
  postGoogle,
  postRefresh,
  deleteAccount,
};
