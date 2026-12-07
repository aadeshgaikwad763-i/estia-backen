const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');

// `Notice` is a deliberately simple, generic tenant-owned resource
// (an announcement/notice board entry). It exists in this foundation ONLY
// to prove out and test the tenant isolation mechanism end-to-end. Future
// modules (teacher-app, admin-canteen, delivery, etc.) should model their
// own tenant-owned collections the same way this one is modeled - see
// API_CONTRACT.md "How future modules should use this backend".
const noticeSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    college: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'College',
      required: true,
      immutable: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

// Tenant-aware index: notices are always listed scoped to one college and
// sorted by recency.
noticeSchema.index({ college: 1, createdAt: -1 });

// Attaches the reusable, tenant-scoped statics (scopedFind, scopedFindById,
// scopedCreate, scopedUpdateById, scopedDeleteById, ...) documented in
// utils/tenantScope.js. Every controller in this codebase uses these
// instead of calling Model.find/findById/... directly, so it is
// structurally impossible to "forget" the tenant filter.
withTenantScope(noticeSchema);

module.exports = mongoose.model('Notice', noticeSchema);
