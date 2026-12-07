const mongoose = require('mongoose');
const { withTenantScope } = require('../utils/tenantScope');

const foodCategorySchema = new mongoose.Schema(
  {
    college: { type: mongoose.Schema.Types.ObjectId, ref: 'College', required: true, immutable: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    // lower-cased name, used only for the case-insensitive uniqueness index.
    nameKey: { type: String, required: true, select: false },
    sortOrder: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        delete ret.nameKey;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// A category name is unique within a college (not globally) - two colleges may
// both have a "Snacks" category.
foodCategorySchema.index({ college: 1, nameKey: 1 }, { unique: true });
foodCategorySchema.index({ college: 1, sortOrder: 1, name: 1 });

withTenantScope(foodCategorySchema);

module.exports = mongoose.model('FoodCategory', foodCategorySchema);
