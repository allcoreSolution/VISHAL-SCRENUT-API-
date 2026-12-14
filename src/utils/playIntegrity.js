const crypto = require('crypto');
const { google } = require('googleapis');
const env = require('../config/env');
const { UnauthorizedError } = require('./errors');

let customVerifier = null;
function setCustomIntegrityVerifier(fn) {
  customVerifier = fn;
}

/** nonce the Flutter app must send to the Integrity API: base64url(sha256(deviceId)). */
function expectedNonce(deviceId) {
  return crypto.createHash('sha256').update(String(deviceId)).digest('base64url');
}

function buildAuth() {
  const options = { scopes: ['https://www.googleapis.com/auth/playintegrity'] };
  if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON.trim();
    options.credentials = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
  } else if (env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH) {
    options.keyFile = env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH;
  } else {
    throw new UnauthorizedError('Play Integrity is not configured on the server', 'INTEGRITY_NOT_CONFIGURED');
  }
  return new google.auth.GoogleAuth(options);
}

/**
 * Optional (PLAY_INTEGRITY_ENFORCE=true) gate for creating NEW guest accounts: proves the call
 * comes from the genuine, Play-recognised app on a genuine device. Raises the cost of mass
 * scripted account creation / deviceId farming.
 */
async function assertPlayIntegrity({ integrityToken, deviceId }) {
  if (customVerifier) return customVerifier({ integrityToken, deviceId, nonce: expectedNonce(deviceId) });
  if (!env.PLAY_INTEGRITY_ENFORCE) return true;

  if (!integrityToken) {
    throw new UnauthorizedError('Play Integrity token required', 'INTEGRITY_TOKEN_REQUIRED');
  }
  try {
    const client = google.playintegrity({ version: 'v1', auth: buildAuth() });
    const res = await client.v1.decodeIntegrityToken({
      packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
      requestBody: { integrityToken },
    });
    const p = (res.data && res.data.tokenPayloadExternal) || {};
    const ok =
      p.requestDetails &&
      p.requestDetails.nonce === expectedNonce(deviceId) &&
      p.requestDetails.requestPackageName === env.GOOGLE_PLAY_PACKAGE_NAME &&
      p.appIntegrity &&
      p.appIntegrity.appRecognitionVerdict === 'PLAY_RECOGNIZED' &&
      p.deviceIntegrity &&
      (p.deviceIntegrity.deviceRecognitionVerdict || []).includes('MEETS_DEVICE_INTEGRITY');
    if (!ok) throw new Error('verdict rejected');
    return true;
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError('Play Integrity verification failed', 'INTEGRITY_CHECK_FAILED');
  }
}

module.exports = { assertPlayIntegrity, setCustomIntegrityVerifier, expectedNonce };
