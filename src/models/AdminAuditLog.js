const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');

const adminAuditLogSchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    target: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    action: {
      type: String,
      enum: ['USER_CREATED', 'USER_UPDATED', 'USER_ACTIVATED', 'USER_DEACTIVATED'],
      required: true,
      immutable: true,
    },
    changes: { type: mongoose.Schema.Types.Mixed, required: true, immutable: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

adminAuditLogSchema.index({ college: 1, target: 1, createdAt: -1 });
adminAuditLogSchema.index({ college: 1, actor: 1, createdAt: -1 });

withTenantScope(adminAuditLogSchema);

module.exports = mongoose.model('AdminAuditLog', adminAuditLogSchema);
