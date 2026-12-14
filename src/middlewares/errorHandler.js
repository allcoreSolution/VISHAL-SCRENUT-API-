const env = require('../config/env');
const { AppError } = require('../utils/errors');
const logger = require('../utils/logger');

function normalizeErrors(code, details) {
  const list = [];
  if (code) {
    list.push({ code, ...(details ? { details } : {}) });
  } else if (details) {
    list.push({ details });
  }
  return list;
}

function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    message: `Cannot ${req.method} ${req.originalUrl}`,
    errors: [{ code: 'ROUTE_NOT_FOUND' }],
  });
}

function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      message: err.message,
      errors: normalizeErrors(err.code, err.details),
    });
  }

  // Mongoose duplicate key error (E11000)
  if (err && (err.code === 11000 || err.code === 11001)) {
    return res.status(409).json({
      success: false,
      message: 'A record with this unique value already exists.',
      errors: [
        {
          code: 'DUPLICATE_RESOURCE',
          fields: err.keyValue ? Object.keys(err.keyValue) : undefined,
        },
      ],
    });
  }

  // Mongoose validation error
  if (err && err.name === 'ValidationError') {
    const fieldErrors = Object.entries(err.errors || {}).map(([field, detail]) => ({
      code: 'VALIDATION_ERROR',
      field,
      message: detail.message,
    }));
    return res.status(400).json({
      success: false,
      message: 'Database validation failed.',
      errors: fieldErrors,
    });
  }

  // Mongoose CastError (invalid ObjectId, etc.)
  if (err && err.name === 'CastError') {
    return res.status(400).json({
      success: false,
      message: `Invalid value for ${err.path}`,
      errors: [{ code: 'INVALID_IDENTIFIER', field: err.path }],
    });
  }

  // Malformed JSON syntax error
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      message: 'Malformed JSON in request body.',
      errors: [{ code: 'INVALID_JSON' }],
    });
  }

  (req.log || logger).error({ err, reqId: req.id }, 'Unhandled error');

  return res.status(500).json({
    success: false,
    message:
      env.NODE_ENV === 'production'
        ? 'An unexpected error occurred.'
        : err.message || 'Internal server error',
    errors: [{ code: 'INTERNAL_SERVER_ERROR' }],
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
