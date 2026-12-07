const env = require('../config/env');

/**
 * One error shape for the whole API:
 *   { success: false, message: string, details?: [{ field, message }] , code?: string }
 * Known/expected errors keep their message; anything unexpected becomes a
 * generic 500 so internals (stack traces, query text) never reach a client.
 */
function classify(err) {
  if (err.isApiError === true) {
    return { status: err.statusCode, message: err.message, details: err.details, code: err.code };
  }
  // Malformed JSON body
  if (err.type === 'entity.parse.failed') {
    return { status: 400, message: 'Request body is not valid JSON' };
  }
  if (err.type === 'entity.too.large') {
    return { status: 413, message: 'Request body is too large' };
  }
  // Mongoose schema validation
  if (err.name === 'ValidationError' && err.errors) {
    return {
      status: 400,
      message: 'Validation failed',
      details: Object.values(err.errors).map((e) => ({ field: e.path, message: e.message })),
    };
  }
  // Malformed ObjectId that reached the database layer
  if (err.name === 'CastError') {
    return { status: 400, message: `Invalid value for '${err.path}'` };
  }
  // Unique index violation (e.g. duplicate food name in the same college)
  if (err.code === 11000) {
    const fields = Object.keys(err.keyPattern || {}).filter((k) => k !== 'college');
    return {
      status: 409,
      message: 'A record with the same unique value already exists',
      details: fields.map((f) => ({ field: f, message: `${f} must be unique` })),
    };
  }
  // MongoDB unreachable / timed out
  if (
    ['MongoServerSelectionError', 'MongoNetworkError', 'MongoNetworkTimeoutError', 'MongoNotConnectedError'].includes(err.name)
  ) {
    return { status: 503, message: 'Database temporarily unavailable, please retry' };
  }
  return { status: 500, message: 'Internal server error' };
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const { status, message, details, code } = classify(err);

  if (status >= 500 && env.nodeEnv !== 'test') {
    // eslint-disable-next-line no-console
    console.error(err);
  }

  const body = { success: false, message };
  if (code) body.code = code;
  if (details && details.length !== 0) body.details = details;
  res.status(status).json(body);
}

function notFoundHandler(req, res) {
  res.status(404).json({ success: false, message: 'Route not found' });
}

module.exports = { errorHandler, notFoundHandler };
