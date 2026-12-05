'use strict';

const { unauthenticated, forbidden } = require('./errors');

/**
 * MVP identity, as agreed in docs/integration-notes.md section 3: the frontend's
 * demo-account switcher sends `X-Demo-User: <users.id>`, and the API looks up
 * the role in the users table. Every role check happens here, server-side.
 *
 * This is NOT authentication: anyone who can reach the API can claim any demo
 * account. Keep the demo environment controlled (PRD section 13).
 *
 * To adopt Cognito later, replace identify() with JWT verification and map the
 * token's subject to users.id. Routes use only req.user, so they don't change.
 */
function identify(pool) {
  return async (req, res, next) => {
    req.user = null;
    const raw = req.get('x-demo-user');
    if (raw === undefined) return next();
    if (!/^[1-9]\d{0,15}$/.test(raw.trim())) return next(unauthenticated('Unknown demo account.'));
    try {
      const { rows } = await pool.query(
        'SELECT id, display_name, role, location_id FROM users WHERE id = $1', [Number(raw.trim())]);
      if (rows.length === 0) return next(unauthenticated('Unknown demo account.'));
      const u = rows[0];
      req.user = { id: u.id, displayName: u.display_name, role: u.role, locationId: u.location_id };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/** Require an identified user, optionally with one of the given roles. */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthenticated());
    if (roles.length && !roles.includes(req.user.role)) return next(forbidden());
    return next();
  };
}

module.exports = { identify, requireRole };
