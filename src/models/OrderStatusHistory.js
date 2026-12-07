const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');
const { ALL_ORDER_STATUSES } = require('../config/constants');

// Append-only audit trail: one row per status change. No API ever updates or
// deletes these rows. The first row of an order has fromStatus = null (creation).
const orderStatusHistorySchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true, immutable: true },
    fromStatus: {
      type: String,
      default: null,
      validate: {
        validator: (v) => v === null || v === undefined || ALL_ORDER_STATUSES.includes(v),
        message: 'fromStatus must be null or a valid order status',
      },
    },
    toStatus: { type: String, enum: ALL_ORDER_STATUSES, required: true },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    changedByRole: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        // API-facing names requested in the spec:
        ret.previousStatus = ret.fromStatus;
        ret.newStatus = ret.toStatus;
        ret.updatedBy = ret.changedBy;
        ret.updatedByRole = ret.changedByRole;
        ret.timestamp = ret.createdAt;
        delete ret.fromStatus;
        delete ret.toStatus;
        delete ret.changedBy;
        delete ret.changedByRole;
        delete ret.__v;
        return ret;
      },
    },
  }
);

orderStatusHistorySchema.index({ college: 1, order: 1, createdAt: 1 });
orderStatusHistorySchema.index(
  { college: 1, order: 1, toStatus: 1 },
  { unique: true, name: 'order_status_history_once_per_status' }
);

withTenantScope(orderStatusHistorySchema);

module.exports = mongoose.model('OrderStatusHistory', orderStatusHistorySchema);
