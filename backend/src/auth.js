'use strict';

const crypto = require('node:crypto');
const { unauthorized, forbidden } = require('./errors');

/**
 * MVP authentication (PRD section 5): seeded demo accounts, each with a bearer
 * token. The database stores only the SHA-256 hash of each token. Role checks
 * happen here in the backend.
 *
 * To switch to Cognito later, replace resolveUser() with JWT verification against
 * the user pool and map the token's subject to users.id. Routes use only
 * req.user = { id, role, displayName }, so they don't change.
 */
const hashToken = (token) => crypto.createHash('sha256').update(token, 'utf8').digest('hex');

function authenticate(pool) {
  return async (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(\S{1,256})$/i.exec(header);
    if (!match) { req.user = null; return next(); }
    try {
      const { rows } = await pool.query(
        'SELECT id, role, display_name FROM users WHERE token_hash = $1',
        [hashToken(match[1])],
      );
      if (rows.length === 0) return next(unauthorized());
      req.user = { id: rows[0].id, role: rows[0].role, displayName: rows[0].display_name };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/** Require a signed-in user, optionally with one of the given roles. */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (roles.length && !roles.includes(req.user.role)) return next(forbidden());
    return next();
  };
}

module.exports = { authenticate, requireRole, hashToken };
