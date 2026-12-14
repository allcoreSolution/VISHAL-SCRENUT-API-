const crypto = require('crypto');
const { IdempotencyRecord } = require('../models');
const { AppError } = require('../utils/errors');

const STALE_IN_PROGRESS_MS = 60 * 1000;

function hashRequest(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const { idempotencyKey: _ignored, ...rest } = body;
  const canonical = JSON.stringify({ m: req.method, p: req.baseUrl + req.path, b: sortKeys(rest) });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(value[k])])
    );
  }
  return value;
}

/**
 * Claim-then-execute idempotency:
 *  1. The first request atomically claims the key (unique index) as IN_PROGRESS.
 *  2. Concurrent duplicates get 409 REQUEST_IN_PROGRESS instead of executing twice.
 *  3. A successful (2xx) response is persisted BEFORE it is sent, then replayed verbatim.
 *  4. Failed responses release the key so the client can safely retry.
 *  5. Re-using a key with a different payload is rejected (422).
 */
function idempotent(endpointName) {
  return async (req, res, next) => {
    const rawKey =
      req.headers['idempotency-key'] ||
      req.headers['x-idempotency-key'] ||
      (req.body && req.body.idempotencyKey);

    if (!rawKey || !req.user) return next();

    const keyText = String(rawKey).trim();
    if (keyText.length < 4 || keyText.length > 128) {
      throw new AppError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency key must be 4-128 characters');
    }

    const scopedKey = `${req.user.id}:${endpointName}:${keyText}`;
    const requestHash = hashRequest(req);

    const claim = async () => {
      try {
        await IdempotencyRecord.create({
          key: scopedKey,
          userId: req.user._id,
          endpoint: endpointName,
          requestHash,
          status: 'IN_PROGRESS',
        });
        return true;
      } catch (err) {
        if (err && err.code === 11000) return false;
        throw err;
      }
    };

    let claimed = await claim();
    if (!claimed) {
      let existing = await IdempotencyRecord.findOne({ key: scopedKey }).lean();

      if (existing && existing.status === 'IN_PROGRESS') {
        const ageMs = Date.now() - new Date(existing.createdAt).getTime();
        if (ageMs > STALE_IN_PROGRESS_MS) {
          await IdempotencyRecord.deleteOne({ key: scopedKey, status: 'IN_PROGRESS', _id: existing._id });
          claimed = await claim();
          existing = claimed ? null : await IdempotencyRecord.findOne({ key: scopedKey }).lean();
        }
      }

      if (!claimed) {
        if (!existing) {
          res.setHeader('Retry-After', '1');
          throw new AppError(409, 'REQUEST_IN_PROGRESS', 'A request with this idempotency key is in progress');
        }
        if (existing.requestHash !== requestHash) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'This idempotency key was already used with a different request payload'
          );
        }
        if (existing.status === 'COMPLETED') {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(existing.statusCode).json(existing.responseBody);
        }
        res.setHeader('Retry-After', '1');
        throw new AppError(409, 'REQUEST_IN_PROGRESS', 'A request with this idempotency key is in progress');
      }
    }

    req.idempotencyKey = scopedKey;

    const originalJson = res.json.bind(res);
    let finalized = false;
    res.json = (body) => {
      if (finalized) return originalJson(body);
      finalized = true;
      const code = res.statusCode;
      const persist =
        code >= 200 && code < 300
          ? IdempotencyRecord.updateOne(
              { key: scopedKey },
              { $set: { status: 'COMPLETED', statusCode: code, responseBody: body } }
            )
          : IdempotencyRecord.deleteOne({ key: scopedKey, status: 'IN_PROGRESS' });
      persist
        .catch(() => {})
        .finally(() => originalJson(body));
      return res;
    };

    res.on('close', () => {
      if (!finalized) {
        finalized = true;
        IdempotencyRecord.deleteOne({ key: scopedKey, status: 'IN_PROGRESS' }).catch(() => {});
      }
    });

    return next();
  };
}

module.exports = { idempotent };
