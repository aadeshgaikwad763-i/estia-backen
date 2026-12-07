const mongoose = require('mongoose');

// SECURITY: this collection NEVER stores the raw refresh token. Only a
// SHA-256 hash of it is persisted (see utils/tokens.js#hashToken). The raw
// token is handed to the client exactly once, at issuance/rotation time, and
// is not recoverable from the database afterwards.
const refreshTokenSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // Denormalized for fast tenant-scoped audit/cleanup queries and so a
    // token can be validated without a second lookup to resolve the user's
    // college.
    college: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'College',
      required: true,
      index: true,
    },
    tokenHash: {
      type: String,
      required: true,
    },
    // All tokens descending from one login share a family id. On detected
    // reuse of an already-rotated (or revoked) token, the ENTIRE family is
    // revoked - this is the standard defense against refresh-token theft.
    family: {
      type: String,
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    replacedByTokenHash: {
      type: String,
      default: null,
    },
    createdByIp: {
      type: String,
      default: null,
    },
  },
  { timestamps: true }
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true });
// TTL index: Mongo automatically deletes documents once expiresAt has
// passed, keeping the collection from growing unbounded.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

refreshTokenSchema.methods.isActive = function isActive() {
  return !this.revokedAt && this.expiresAt > new Date();
};

module.exports = mongoose.model('RefreshToken', refreshTokenSchema);
