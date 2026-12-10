const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');
const { paiseToRupees } = require('../utils/money');
const { FOOD_LIMITS } = require('../config/constants');

const foodSchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    nameKey: { type: String, required: true, select: false },
    description: { type: String, trim: true, maxlength: 500, default: '' },
    // Stored as integer paise (see utils/money.js). The API exposes `price` in rupees.
    pricePaise: {
      type: Number,
      required: true,
      min: 1,
      max: FOOD_LIMITS.MAX_PRICE_PAISE,
      validate: { validator: Number.isInteger, message: 'pricePaise must be an integer' },
    },
    image: { type: String, trim: true, maxlength: 500, default: '' },
    category: { type: mongoose.Schema.Types.ObjectId, ref: 'FoodCategory', required: true },
    isAvailable: { type: Boolean, default: true },
    isLowStock: { type: Boolean, default: false },
    prepTimeMinutes: { type: Number, min: 1, max: 240, default: 10 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        ret.price = paiseToRupees(ret.pricePaise);
        delete ret.pricePaise;
        delete ret.nameKey;
        delete ret.__v;
        return ret;
      },
    },
  }
);

foodSchema.index({ college: 1, nameKey: 1 }, { unique: true });
foodSchema.index({ college: 1, category: 1, isAvailable: 1 });
foodSchema.index({ college: 1, isAvailable: 1, createdAt: -1 });

withTenantScope(foodSchema);

module.exports = mongoose.model('Food', foodSchema);
