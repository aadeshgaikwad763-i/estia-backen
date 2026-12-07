const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');
const { ALL_NOTIFICATION_TYPES } = require('../config/constants');

const notificationSchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    recipient: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    type: { type: String, enum: ALL_NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    message: { type: String, required: true, trim: true, maxlength: 500 },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

notificationSchema.index({ college: 1, recipient: 1, createdAt: -1 });
notificationSchema.index({ college: 1, recipient: 1, isRead: 1, createdAt: -1 });

withTenantScope(notificationSchema);

module.exports = mongoose.model('Notification', notificationSchema);
