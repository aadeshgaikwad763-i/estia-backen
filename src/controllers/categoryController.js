const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const FoodCategory = require('../models/FoodCategory');
const Food = require('../models/Food');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');

// GET /api/categories  (any authenticated role, own college)
const listCategories = asyncHandler(async (req, res) => {
  const categories = await FoodCategory.scopedFind(req.tenant.collegeId, {}, null, {
    sort: { sortOrder: 1, name: 1 },
  });
  res.json({ success: true, categories });
});

// POST /api/categories  (canteen | admin)
const createCategory = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 60 });
  const sortOrder = v.int(body, 'sortOrder', { min: 0, max: 100000 });
  v.done();

  const category = await FoodCategory.scopedCreate(req.tenant.collegeId, {
    name,
    nameKey: name.toLowerCase(),
    sortOrder: sortOrder ?? 0,
  });
  res.status(201).json({ success: true, category });
});

// PUT /api/categories/:id  (canteen | admin)
const updateCategory = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { max: 60 });
  const sortOrder = v.int(body, 'sortOrder', { min: 0, max: 100000 });
  v.done();

  const update = {};
  if (name !== undefined) {
    update.name = name;
    update.nameKey = name.toLowerCase();
  }
  if (sortOrder !== undefined) update.sortOrder = sortOrder;
  if (Object.keys(update).length === 0) throw ApiError.badRequest('Provide name and/or sortOrder to update');

  const category = await FoodCategory.scopedUpdateById(req.tenant.collegeId, req.params.id, update);
  if (!category) throw ApiError.notFound('Category not found');
  res.json({ success: true, category });
});

// DELETE /api/categories/:id  (canteen | admin) - refused while foods use it
const deleteCategory = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const { collegeId } = req.tenant;

  const category = await FoodCategory.scopedFindById(collegeId, req.params.id);
  if (!category) throw ApiError.notFound('Category not found');

  const inUse = await Food.scopedCount(collegeId, { category: category._id });
  if (inUse > 0) {
    throw ApiError.conflict(`Category is used by ${inUse} food item(s); move or delete them first`);
  }

  await FoodCategory.scopedDeleteById(collegeId, category._id);
  res.json({ success: true, message: 'Category deleted' });
});

module.exports = { listCategories, createCategory, updateCategory, deleteCategory };
