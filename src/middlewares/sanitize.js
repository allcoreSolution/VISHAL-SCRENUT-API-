/**
 * Deeply strips MongoDB operator injection keys (starting with '$' or containing '.')
 * from objects in request bodies, query params, and route params.
 */
function sanitizeValue(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (key.startsWith('$') || key.includes('.')) {
        continue;
      }
      clean[key] = sanitizeValue(val);
    }
    return clean;
  }
  return value;
}

function sanitizeInput(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body);
  }
  if (req.params && typeof req.params === 'object') {
    for (const [k, v] of Object.entries(req.params)) {
      if (k.startsWith('$') || k.includes('.')) {
        delete req.params[k];
      } else if (typeof v === 'string' && v.startsWith('$')) {
        req.params[k] = v.replace(/^\$+/, '');
      }
    }
  }
  next();
}

module.exports = {
  sanitizeValue,
  sanitizeInput,
};
