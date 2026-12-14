const { OAuth2Client } = require('google-auth-library');
const env = require('../../config/env');
const logger = require('../../utils/logger');
const { UnauthorizedError, BadRequestError } = require('../../utils/errors');
const shopIapService = require('./shopIap.service');

const oauthClient = new OAuth2Client();
let customAuthVerifier = null;

function setRtdnAuthVerifier(fn) {
  customAuthVerifier = fn;
}

/** Pub/Sub push subscriptions sign each request with a Google OIDC token we must verify. */
async function verifyPushAuth(authorizationHeader) {
  if (customAuthVerifier) return customAuthVerifier(authorizationHeader);

  if (!authorizationHeader || !authorizationHeader.startsWith('Bearer ')) {
    throw new UnauthorizedError('Missing Pub/Sub push token', 'RTDN_UNAUTHORIZED');
  }
  if (!env.RTDN_PUSH_AUDIENCE || !env.RTDN_PUSH_SERVICE_ACCOUNT) {
    throw new UnauthorizedError('RTDN push authentication is not configured', 'RTDN_NOT_CONFIGURED');
  }
  try {
    const ticket = await oauthClient.verifyIdToken({
      idToken: authorizationHeader.slice(7).trim(),
      audience: env.RTDN_PUSH_AUDIENCE,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email_verified || payload.email !== env.RTDN_PUSH_SERVICE_ACCOUNT) {
      throw new Error('unexpected principal');
    }
  } catch (_err) {
    throw new UnauthorizedError('Invalid Pub/Sub push token', 'RTDN_UNAUTHORIZED');
  }
  return true;
}

async function handlePlayNotification(body, authorizationHeader) {
  await verifyPushAuth(authorizationHeader);

  const encoded = body && body.message && body.message.data;
  if (!encoded) throw new BadRequestError('Missing Pub/Sub message data', 'RTDN_BAD_MESSAGE');

  let notification;
  try {
    notification = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch (_err) {
    throw new BadRequestError('Malformed Pub/Sub message data', 'RTDN_BAD_MESSAGE');
  }

  if (notification.packageName && notification.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME) {
    logger.warn({ packageName: notification.packageName }, 'RTDN for unexpected package ignored');
    return { handled: false, reason: 'PACKAGE_MISMATCH' };
  }

  const voided = notification.voidedPurchaseNotification;
  if (voided && voided.purchaseToken) {
    const result = await shopIapService.handleVoidedPurchase({ purchaseToken: voided.purchaseToken });
    return { handled: true, type: 'VOIDED_PURCHASE', result: result.status };
  }

  // Other notification types need no action (purchases are credited by the client-driven verify flow).
  return { handled: false, reason: 'IGNORED_TYPE' };
}

module.exports = { handlePlayNotification, setRtdnAuthVerifier };
