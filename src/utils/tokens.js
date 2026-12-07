const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const env = require('../config/env');

/**
 * Access token (JWT): short-lived, signed, carries user id + role + college
 * as a *convenience/perf hint* for downstream logging etc. It is NEVER the
 * source of truth for authorization - `middleware/authenticate.js` always
 * re-resolves role/college from the database on every request so that a
 * role change, deactivation, or tenant reassignment takes effect
 * immediately instead of waiting out the token's lifetime.
 */
function signAccessToken(user) {
  const payload = {
    sub: user._id.toString(),
    role: user.role,
    collegeId: user.college.toString(),
    platformRole: user.platformRole || null,
  };
  return jwt.sign(payload, env.jwtAccessSecret, {
    expiresIn: env.jwtAccessExpiresIn,
  });
}

function verifyAccessToken(token) {
  return jwt.verify(token, env.jwtAccessSecret);
}

/**
 * Refresh token: an opaque, high-entropy random string - NOT a JWT. The raw
 * value is returned to the client exactly once. Only its SHA-256 hash is
 * persisted (see models/RefreshToken.js), so a database leak does not
 * expose usable tokens (same principle as password hashing, using a fast
 * hash here is fine because the input already has 256 bits of entropy -
 * unlike a password, it is not guessable/brute-forceable offline).
 */
function generateRefreshToken() {
  return crypto.randomBytes(48).toString('hex');
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function generateFamilyId() {
  return crypto.randomBytes(16).toString('hex');
}

function refreshTokenExpiryDate() {
  const days = env.jwtRefreshExpiresInDays;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  generateRefreshToken,
  hashToken,
  generateFamilyId,
  refreshTokenExpiryDate,
};
