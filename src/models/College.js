const mongoose = require('mongoose');

// The College document IS the tenant. Every tenant-owned collection stores a
// `college` ObjectId reference back to a document in this collection, and
// every tenant-owned query MUST be scoped by it (see utils/tenantScope.js).
const collegeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    // Unique, human-assignable tenant identifier (e.g. "MIT-PUNE"). This is
    // the ONLY thing the outside world ever supplies to select a college
    // (e.g. during public student registration). It is never used, by
    // itself, as authorization for anything - the authenticate middleware
    // always re-resolves the caller's actual college from the DB.
    code: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 2,
      maxlength: 20,
      match: /^[A-Z0-9_-]+$/,
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    city: { type: String, trim: true, default: '' },
    ownerPhone: { type: String, trim: true, sparse: true, unique: true, match: /^\+[1-9]\d{7,14}$/ },
    ownerEmail: { type: String, trim: true, lowercase: true, default: '' },
    requireStudentApproval: { type: Boolean, default: false },
    canteenIsOpen: { type: Boolean, default: true },
    canteenOpeningTime: { type: String, default: '08:00', match: /^(?:[01]\d|2[0-3]):[0-5]\d$/ },
    canteenClosingTime: { type: String, default: '18:00', match: /^(?:[01]\d|2[0-3]):[0-5]\d$/ },
    activated: { type: Boolean, default: true },
    trialEndsAt: { type: Date, default: null },
    studentLimit: { type: Number, default: null, min: 0 },
    codeRotatedAt: { type: Date, default: null },
    registeredVia: { type: String, enum: ['platform', 'self'], default: 'platform' },
    lastOrderAt: { type: Date, default: null },
    suspendedReason: { type: String, trim: true, default: '' },
    adminUserRevision: {
      type: Number,
      default: 0,
      select: false,
    },
  },
  { timestamps: true }
);

// Tenant identifier must be globally unique - this is the one place a
// "global" (non-tenant-scoped) uniqueness constraint is correct, because the
// College collection itself defines the tenants.
collegeSchema.index({ code: 1 }, { unique: true });

module.exports = mongoose.model('College', collegeSchema);
