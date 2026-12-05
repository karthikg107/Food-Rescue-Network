'use strict';

/**
 * Every error response has the shape agreed in docs/integration-notes.md section 3:
 *   { "error": { "code": "SOME_CODE", "message": "One short readable sentence.", "details"?: ... } }
 * The frontend shows `message` to users as written.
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
const unauthenticated = (message = 'Choose a demo account to continue.') => new HttpError(401, 'UNAUTHENTICATED', message);
const forbidden = (message = 'Your account is not allowed to do that.') => new HttpError(403, 'FORBIDDEN', message);
const notFound = (message) => new HttpError(404, 'NOT_FOUND', message);
const conflict = (code, message, details) => new HttpError(409, code, message, details);

function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'There is no such API route.' } });
}

function makeErrorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (err instanceof HttpError) {
      const body = { code: err.code, message: err.message };
      if (err.details !== undefined) body.details = err.details;
      return res.status(err.status).json({ error: body });
    }
    // From express.json(): malformed or oversized body.
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'The request body is not valid JSON.' } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' } });
    }
    // Anything else is a bug or an infrastructure problem: details go to the log only.
    logger.error('unhandled_error', {
      requestId: req.id, method: req.method, path: req.originalUrl.split('?')[0],
      error: err.message, pgCode: err.code, stack: err.stack,
    });
    return res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server. Please try again.' } });
  };
}

module.exports = {
  HttpError, badRequest, unauthenticated, forbidden, notFound, conflict,
  notFoundHandler, makeErrorHandler,
};
