const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');
const { paiseToRupees } = require('../utils/money');
const { ALL_ORDER_STATUSES, ORDER_STATUS, ALL_LOCATION_KINDS } = require('../config/constants');

/**
 * THE shared Order model. Student, canteen/admin and delivery modules all read
 * and write orders through this one collection - never a second Order model.
 */

// ONE transform shared by the order and its item sub-documents. It only touches
// fields that are present, so it is correct no matter which level Mongoose
// applies it to (and idempotent if it is ever applied twice).
function orderJsonTransform(doc, ret) {
  if (ret.unitPricePaise !== undefined) {
    ret.unitPrice = paiseToRupees(ret.unitPricePaise);
    ret.lineTotal = paiseToRupees(ret.lineTotalPaise);
    delete ret.unitPricePaise;
    delete ret.lineTotalPaise;
  }
  if (ret.totalAmountPaise !== undefined) {
    ret.totalAmount = paiseToRupees(ret.totalAmountPaise);
    delete ret.totalAmountPaise;
  }
  // Only the order itself has `items`; sub-documents and populated users don't get an `id`.
  if (ret._id !== undefined && ret.items !== undefined) ret.id = ret._id;
  delete ret.__v;
  return ret;
}

// Price snapshot: name + unit price are COPIED from the Food at order time, so
// later menu edits/deletes never change what an existing order cost.
const orderItemSchema = new mongoose.Schema(
  {
    food: { type: mongoose.Schema.Types.ObjectId, ref: 'Food', required: true },
    name: { type: String, required: true },
    unitPricePaise: { type: Number, required: true, min: 1 },
    quantity: { type: Number, required: true, min: 1 },
    lineTotalPaise: { type: Number, required: true, min: 1 },
  },
  {
    _id: false,
    toJSON: { transform: orderJsonTransform },
  }
);

const ratingSchema = new mongoose.Schema(
  {
    stars: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 500, default: '' },
    ratedAt: { type: Date, required: true },
    ratedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { _id: false }
);

const locationSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ALL_LOCATION_KINDS, default: 'room' },
    name: { type: String, required: true, trim: true, maxlength: 60 }, // display name, e.g. "Lab 3", "Room 204"
    building: { type: String, trim: true, maxlength: 60, default: '' },
    floor: { type: String, trim: true, maxlength: 20, default: '' },
    room: { type: String, trim: true, maxlength: 40, default: '' }, // room or lab number
    notes: { type: String, trim: true, maxlength: 200, default: '' }, // delivery instructions
    instructions: { type: String, trim: true, maxlength: 200, default: '' }, // alias of notes (same value)
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },

    orderNumber: { type: String, required: true, immutable: true }, // ORD-000042 (unique per college)
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    idempotencyKey: { type: String, select: false },
    idempotencyRequestHash: { type: String, select: false },

    items: {
      type: [orderItemSchema],
      validate: { validator: (v) => Array.isArray(v) && v.length > 0, message: 'An order needs at least one item' },
    },
    itemCount: { type: Number, required: true, min: 1 }, // total quantity across items
    totalAmountPaise: { type: Number, required: true, min: 1 }, // computed on the SERVER only
    paymentMethod: { type: String, enum: ['COUNTER', 'UPI'], default: 'COUNTER' },
    pickupCode: { type: String, select: false, match: /^\d{4}$/ },
    pickupCodeWrongAttempts: { type: Number, default: 0, min: 0, max: 5, select: false },
    estimatedReadyAt: { type: Date, default: null },
    rating: { type: ratingSchema, default: null },

    location: { type: locationSchema, required: true },
    notes: { type: String, trim: true, maxlength: 300, default: '' },

    status: { type: String, enum: ALL_ORDER_STATUSES, default: ORDER_STATUS.PLACED, required: true },
    statusUpdatedAt: { type: Date, default: Date.now },

    // Delivery assignment. `assignedDelivery: null` means "not assigned yet" -
    // the assignment endpoint does an atomic `assignedDelivery: null` ->
    // userId update, which is what prevents duplicate assignment.
    assignedDelivery: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    assignedAt: { type: Date, default: null },
    assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },

    // When each status was reached.
    acceptedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    preparingAt: { type: Date, default: null },
    readyAt: { type: Date, default: null },
    pickedUpAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },

    rejectionReason: { type: String, trim: true, maxlength: 300, default: '' },
    cancellationReason: { type: String, trim: true, maxlength: 300, default: '' },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  {
    timestamps: true,
    toJSON: { transform: orderJsonTransform },
  }
);

// Indexes match the real access patterns (every one is tenant-first):
orderSchema.index({ college: 1, orderNumber: 1 }, { unique: true });
orderSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true, name: 'order_idempotency_key_unique' });
orderSchema.index({ college: 1, customer: 1, createdAt: -1 }); // "my orders"
orderSchema.index({ college: 1, status: 1, createdAt: -1 }); // canteen queues, counts
orderSchema.index({ college: 1, assignedDelivery: 1, status: 1, createdAt: -1 }); // delivery lists
orderSchema.index({ college: 1, createdAt: -1 }); // "today's orders"
orderSchema.index({ college: 1, status: 1, deliveredAt: -1 }); // revenue / completed

withTenantScope(orderSchema);

module.exports = mongoose.model('Order', orderSchema);
