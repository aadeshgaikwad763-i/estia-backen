const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const Food = require('../models/Food');
const FoodCategory = require('../models/FoodCategory');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');
const { parsePagination, paginationMeta, escapeRegex } = require('../utils/pagination');
const imageUpload = require('../utils/imageUpload');
const { rupeesToPaise } = require('../utils/money');
const { STAFF_ROLES, FOOD_LIMITS } = require('../config/constants');

const SORTS = {
  newest: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  price_asc: { pricePaise: 1, _id: 1 },
  price_desc: { pricePaise: -1, _id: 1 },
  name: { nameKey: 1, _id: 1 },
};

const isStaff = (req) => STAFF_ROLES.includes(req.user.role);

function parsePrice(v, body, { required }) {
  if (!v.has(body, 'price')) {
    if (required) v.add('price', 'price is required');
    return undefined;
  }
  const paise = rupeesToPaise(body.price, { maxPaise: FOOD_LIMITS.MAX_PRICE_PAISE });
  if (paise === null) {
    v.add('price', `price must be a positive amount in rupees with at most 2 decimals (max ${FOOD_LIMITS.MAX_PRICE_PAISE / 100})`);
    return undefined;
  }
  return paise;
}

async function assertCategoryExists(collegeId, categoryId) {
  const category = await FoodCategory.scopedFindById(collegeId, categoryId);
  if (!category) {
    throw ApiError.badRequest('Validation failed', [{ field: 'categoryId', message: 'Category not found' }]);
  }
  return category;
}

// GET /api/foods?search=&categoryId=&available=&sort=&page=&limit=
// Students can see unavailable items so the menu can explain sold-out items;
// order creation still validates availability server-side.
const listFoods = asyncHandler(async (req, res) => {
  const { collegeId } = req.tenant;
  const q = req.query;
  const v = new Validator();
  const search = v.string(q, 'search', { max: 100 });
  const categoryId = v.objectId(q, 'categoryId');
  const available = v.boolean(q, 'available');
  const sort = v.oneOf(q, 'sort', Object.keys(SORTS)) || 'newest';
  v.done();
  const { page, limit, skip } = parsePagination(q);

  const filter = {};
  if (categoryId) filter.category = categoryId;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { description: rx }];
  }
  if (isStaff(req) && available !== undefined) filter.isAvailable = available;

  const [foods, total] = await Promise.all([
    Food.scopedFind(collegeId, filter, null, { sort: SORTS[sort], skip, limit }).populate('category', 'name'),
    Food.scopedCount(collegeId, filter),
  ]);

  res.json({ success: true, foods, pagination: paginationMeta(total, page, limit) });
});

// GET /api/foods/:id
const getFood = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const food = await Food.scopedFindById(req.tenant.collegeId, req.params.id).populate('category', 'name');
  if (!food) throw ApiError.notFound('Food not found');
  res.json({ success: true, food });
});

// POST /api/foods  (canteen | admin)
const createFood = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 100 });
  const description = v.string(body, 'description', { max: 500 });
  const pricePaise = parsePrice(v, body, { required: true });
  const image = v.imageRef(body, 'image');
  const categoryId = v.objectId(body, 'categoryId', { required: true });
  const isAvailable = v.boolean(body, 'isAvailable');
  const isLowStock = v.boolean(body, 'isLowStock');
  const prepTimeMinutes = v.int(body, 'prepTimeMinutes', { min: 1, max: 240 });
  v.done();

  const { collegeId } = req.tenant;
  await assertCategoryExists(collegeId, categoryId);

  const food = await Food.scopedCreate(collegeId, {
    name,
    nameKey: name.toLowerCase(),
    description: description || '',
    pricePaise,
    image: image || '',
    category: categoryId,
    isAvailable: isAvailable === undefined ? true : isAvailable,
    isLowStock: isLowStock === undefined ? false : isLowStock,
    prepTimeMinutes: prepTimeMinutes === undefined ? 10 : prepTimeMinutes,
    createdBy: req.user._id,
  });
  await food.populate('category', 'name');
  res.status(201).json({ success: true, food });
});

// PUT /api/foods/:id  (canteen | admin) - partial update; send only changed fields
const updateFood = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { max: 100 });
  const description = v.string(body, 'description', { max: 500 });
  const pricePaise = parsePrice(v, body, { required: false });
  const image = v.imageRef(body, 'image');
  const categoryId = v.objectId(body, 'categoryId');
  const isAvailable = v.boolean(body, 'isAvailable');
  const isLowStock = v.boolean(body, 'isLowStock');
  const prepTimeMinutes = v.int(body, 'prepTimeMinutes', { min: 1, max: 240 });
  v.done();

  const update = {};
  if (name !== undefined) {
    update.name = name;
    update.nameKey = name.toLowerCase();
  }
  if (description !== undefined) update.description = description;
  else if (body.description === '') update.description = ''; // explicit clear
  if (pricePaise !== undefined) update.pricePaise = pricePaise;
  if (image !== undefined) update.image = image;
  else if (body.image === '') update.image = '';
  if (categoryId !== undefined) update.category = categoryId;
  if (isAvailable !== undefined) update.isAvailable = isAvailable;
  if (isLowStock !== undefined) update.isLowStock = isLowStock;
  if (prepTimeMinutes !== undefined) update.prepTimeMinutes = prepTimeMinutes;
  if (Object.keys(update).length === 0) throw ApiError.badRequest('No updatable fields supplied');

  const { collegeId } = req.tenant;
  if (categoryId) await assertCategoryExists(collegeId, categoryId);
  update.updatedBy = req.user._id;

  const food = await Food.scopedUpdateById(collegeId, req.params.id, update);
  if (!food) throw ApiError.notFound('Food not found');
  await food.populate('category', 'name');
  res.json({ success: true, food });
});

// PATCH /api/foods/:id/availability  (canteen | admin)  body: { isAvailable: boolean }
const setAvailability = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const isAvailable = v.boolean(body, 'isAvailable', { required: true });
  v.done();

  const food = await Food.scopedUpdateById(req.tenant.collegeId, req.params.id, {
    isAvailable,
    updatedBy: req.user._id,
  });
  if (!food) throw ApiError.notFound('Food not found');
  await food.populate('category', 'name');
  res.json({ success: true, food });
});

// DELETE /api/foods/:id  (canteen | admin)
// Safe for history: orders store a name/price SNAPSHOT, not a live reference.
const deleteFood = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const food = await Food.scopedDeleteById(req.tenant.collegeId, req.params.id);
  if (!food) throw ApiError.notFound('Food not found');
  res.json({ success: true, message: 'Food deleted' });
});


/**
 * POST /api/foods/image  (canteen/admin)  body: { data: <base64 JPEG|PNG|WebP>, contentType? }
 * Returns { image: '/uploads/foods/<collegeId>/<random>.jpg' } - pass that value as `image` to
 * POST/PUT /api/foods. Type is detected from the file bytes; max 2 MB; stored per college.
 */
const uploadFoodImage = asyncHandler(async (req, res) => {
  const buf = imageUpload.decodeBase64Image(req.body && req.body.data);
  const image = await imageUpload.saveFoodImage(req.tenant.collegeId, buf);
  res.status(201).json({ success: true, image });
});

module.exports = { listFoods, getFood, createFood, updateFood, setAvailability, deleteFood, uploadFoodImage };
