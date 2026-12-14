const { ok } = require('../../utils/response');
const playerService = require('./player.service');

async function getState(req, res) {
  const state = await playerService.getPlayerState(req.user._id);
  return ok(res, state, 200, 'Player state fetched');
}

async function putSync(req, res) {
  const result = await playerService.syncPlayerState(req.user._id, req.validatedBody, req.body);
  return ok(res, result, 200, 'Player state synchronized');
}

async function patchPreferences(req, res) {
  const result = await playerService.updatePreferences(req.user._id, req.validatedBody);
  return ok(res, result, 200, 'Preferences updated');
}

module.exports = {
  getState,
  putSync,
  patchPreferences,
};
