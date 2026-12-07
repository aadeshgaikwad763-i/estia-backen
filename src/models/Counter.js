const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');

// Per-college atomic sequence generator (used for human-friendly order numbers
// like ORD-000042). One document per (college, key); incremented with a single
// atomic $inc so two simultaneous orders can never receive the same number.
const counterSchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    key: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { timestamps: false }
);

counterSchema.index({ college: 1, key: 1 }, { unique: true });

withTenantScope(counterSchema);

module.exports = mongoose.model('Counter', counterSchema);
