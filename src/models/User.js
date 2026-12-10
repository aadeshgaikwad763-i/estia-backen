const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { ALL_TENANT_ROLES, PLATFORM_ROLES } = require('../config/roles');
const { withTenantScope } = require('../utils/tenantScope');

const firebaseIdentitySchema = new mongoose.Schema(
  {
    uid: { type: String, required: true, trim: true },
    providers: [{ type: String, enum: ['phone', 'google', 'password'], required: true }],
    phoneNumber: { type: String, trim: true },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    phone: {
      type: String,
      trim: true,
      match: /^[6-9]\d{9}$/,
      default: undefined,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ALL_TENANT_ROLES,
      required: true,
    },
    // Every user belongs to exactly one College (tenant). This is the field
    // every tenant-scoping check ultimately relies on. It is set ONLY by
    // server-side logic (registration/admin-create/seed scripts) - it is
    // never accepted from a client on subsequent requests and is immutable
    // after creation via the public API surface.
    college: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'College',
      required: true,
      immutable: true,
    },
    // Separate dimension from `role`. Deliberately NOT part of the `role`
    // enum and NEVER settable through registration, login, or any
    // tenant-scoped admin endpoint - only via direct DB write
    // (scripts/seedPlatformAdmin.js) or a platform-admin-only route.
    platformRole: {
      type: String,
      enum: [null, PLATFORM_ROLES.PLATFORM_ADMIN],
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    approvalStatus: {
      type: String,
      enum: ['approved', 'pending', 'rejected'],
      default: 'approved',
    },
    emailVerified: {
      type: Boolean,
      default: true,
    },
    lastLoginAt: {
      type: Date,
    },
    firebaseAuth: {
      type: [firebaseIdentitySchema],
      default: [],
      select: false,
    },
    pushTokens: {
      type: [String],
      default: [],
      select: false,
    },
  },
  { timestamps: true }
);

// Email is globally unique across the platform (simplifies login - a user
// does not need to also supply a college code to disambiguate). This is a
// deliberate design decision documented in API_CONTRACT.md.
userSchema.index({ email: 1 }, { unique: true });

// Tenant-aware index: every "list users in my college" / "list users in my
// college with this role" query (used constantly by tenant-scoped admins)
// hits this compound index instead of a collection scan.
userSchema.index({ college: 1, role: 1 });
// Delivery-staff lookups ("active delivery users of my college").
userSchema.index({ college: 1, role: 1, isActive: 1 });
// One Firebase identity may be linked to only one ESTIA account, regardless of provider.
userSchema.index({ 'firebaseAuth.uid': 1 }, { unique: true, sparse: true });
userSchema.index({ 'firebaseAuth.phoneNumber': 1 }, { unique: true, sparse: true });

userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.passwordHash);
};

userSchema.statics.hashPassword = function hashPassword(plain) {
  return bcrypt.hash(plain, env.bcryptSaltRounds);
};

userSchema.methods.toSafeJSON = function toSafeJSON() {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    phone: this.phone || undefined,
    role: this.role,
    college: this.college,
    platformRole: this.platformRole || undefined,
    isActive: this.isActive,
    approvalStatus: this.approvalStatus || 'approved',
    emailVerified: this.emailVerified !== false,
    createdAt: this.createdAt,
  };
};

// User is tenant-owned too: expose the same scoped* statics as every other model.
withTenantScope(userSchema);

module.exports = mongoose.model('User', userSchema);
