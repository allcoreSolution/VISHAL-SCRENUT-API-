const crypto = require('crypto');
const env = require('../config/env');

/**
 * Stable, non-reversible account identifier handed to the Flutter client so it can pass it to
 * Google Play as `obfuscatedAccountId` when launching the billing flow. The server later checks
 * that Play's purchase record carries the same value, binding the purchase to this player.
 */
function iapAccountId(userId) {
  return crypto
    .createHmac('sha256', env.IAP_ACCOUNT_SALT)
    .update(String(userId))
    .digest('hex')
    .slice(0, 32);
}

module.exports = { iapAccountId };
