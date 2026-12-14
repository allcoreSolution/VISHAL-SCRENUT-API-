const { BadRequestError } = require('../utils/errors');

function validate({ body, params, query } = {}) {
  return (req, _res, next) => {
    if (params) {
      const result = params.safeParse(req.params);
      if (!result.success) {
        throw new BadRequestError(
          'Invalid route parameters',
          'VALIDATION_ERROR',
          result.error.flatten().fieldErrors
        );
      }
      req.validatedParams = result.data;
    }

    if (query) {
      const result = query.safeParse(req.query);
      if (!result.success) {
        throw new BadRequestError(
          'Invalid query parameters',
          'VALIDATION_ERROR',
          result.error.flatten().fieldErrors
        );
      }
      req.validatedQuery = result.data;
    }

    if (body) {
      const result = body.safeParse(req.body || {});
      if (!result.success) {
        throw new BadRequestError(
          'Invalid request body',
          'VALIDATION_ERROR',
          result.error.flatten().fieldErrors
        );
      }
      req.validatedBody = result.data;
    }

    next();
  };
}

module.exports = { validate };
