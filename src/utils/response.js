function ok(res, data = {}, statusCode = 200, message = 'Operation successful') {
  return res.status(statusCode).json({
    success: true,
    message,
    data,
  });
}

module.exports = { ok };
