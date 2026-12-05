'use strict';

/**
 * Every error response has the same shape:
 *   { "error": { "code": "SOME_CODE", "message": "Human readable", "details"?: [...] } }
 */
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const badRequest = (message, details) => new HttpError(400, 'VALIDATION_ERROR', message, details);
const unauthorized = () => new HttpError(401, 'UNAUTHORIZED', 'A valid bearer token is required.');
const forbidden = (message = 'You do not have permission to do this.') => new HttpError(403, 'FORBIDDEN', message);
const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found.`);
const conflict = (code, message) => new HttpError(409, code, message);

function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
}

function makeErrorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (err instanceof HttpError) {
      if (err.status >= 500) logger.error('request_failed', { requestId: req.id, code: err.code });
      const body = { code: err.code, message: err.message };
      if (err.details) body.details = err.details;
      return res.status(err.status).json({ error: body });
    }
    // Malformed JSON body or body too large from express.json()
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON.' } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } });
    }
    logger.error('unhandled_error', {
      requestId: req.id, method: req.method, path: req.path,
      error: err.message, pgCode: err.code, stack: err.stack,
    });
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
  };
}

module.exports = {
  HttpError, badRequest, unauthorized, forbidden, notFound, conflict,
  notFoundHandler, makeErrorHandler,
};
