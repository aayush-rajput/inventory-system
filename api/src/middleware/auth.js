const jwt = require('jsonwebtoken');
const config = require('../config');
const { query } = require('../db');
const { unauthorized, forbidden } = require('../utils/errors');

/** Reads "Authorization: Bearer <jwt>", verifies it and sets req.user = { id, role, email }. */
async function authenticate(req, _res, next) {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) throw unauthorized('Missing Bearer token');

  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret);
  } catch {
    throw unauthorized('Invalid or expired token');
  }

  // Check the account is still active, so deactivating a user takes effect immediately.
  const { rows } = await query('SELECT id, role, email, is_active FROM users WHERE id = $1', [
    Number(payload.sub),
  ]);
  if (!rows[0] || !rows[0].is_active) throw unauthorized('Account is disabled or does not exist');

  req.user = { id: rows[0].id, role: rows[0].role, email: rows[0].email };
  next();
}

/** RBAC: allow the request only if the user's role is in the list. Use AFTER authenticate. */
const authorize =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) throw forbidden();
    next();
  };

const ADMIN = 'admin';
const MANAGER = 'manager';
const STAFF = 'staff';

module.exports = { authenticate, authorize, ADMIN, MANAGER, STAFF };
