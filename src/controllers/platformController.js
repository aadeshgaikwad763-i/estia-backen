const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const College = require('../models/College');
const User = require('../models/User');
const { TENANT_ROLES } = require('../config/roles');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');
const Order = require('../models/Order');
const { parsePagination, paginationMeta, escapeRegex } = require('../utils/pagination');

/**
 * POST /api/platform/colleges  (requirePlatformAdmin)
 * The only place a new tenant is ever created.
 */
const createCollege = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 120 });
  const code = v.string(body, 'code', {
    required: true,
    min: 2,
    max: 20,
    pattern: /^[A-Za-z0-9_-]+$/,
    patternMessage: 'code may only contain letters, digits, - and _',
  });
  const address = v.string(body, 'address', { max: 300 });
  v.done();

  const normalizedCode = code.toUpperCase();
  const existing = await College.findOne({ code: normalizedCode });
  if (existing) {
    throw ApiError.conflict('A college with this code already exists');
  }

  const college = await College.create({
    name,
    code: normalizedCode,
    address: address || '',
    registeredVia: 'platform',
    activated: true,
    trialEndsAt: null,
  });
  res.status(201).json({ success: true, college });
});

/**
 * POST /api/platform/colleges/:collegeId/admin  (requirePlatformAdmin)
 * Bootstraps the FIRST admin account for a newly created college. After
 * this, that college's own admin(s) use POST /api/auth/staff to create
 * further staff accounts within their own tenant - the platform admin does
 * not need to be involved again for routine staff management.
 */
const createCollegeAdmin = asyncHandler(async (req, res) => {
  const { collegeId } = req.params;
  requireObjectIdParam(collegeId, 'collegeId');
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 100 });
  const email = v.email(body, 'email', { required: true });
  const password = v.secret(body, 'password', { required: true, min: 8, max: 128 });
  v.done();

  const college = await College.findById(collegeId);
  if (!college) {
    throw ApiError.notFound('College not found');
  }

  const existing = await User.findOne({ email });
  if (existing) {
    throw ApiError.conflict('An account with this email already exists');
  }

  const passwordHash = await User.hashPassword(password);
  const admin = await User.create({
    name,
    email,
    passwordHash,
    role: TENANT_ROLES.ADMIN,
    college: college._id,
  });

  res.status(201).json({ success: true, user: admin.toSafeJSON() });
});

/**
 * GET /api/platform/colleges  (requirePlatformAdmin)
 */
const listColleges = asyncHandler(async (req, res) => {
  const v = new Validator();
  const search = v.string(req.query, 'search', { max: 100 });
  v.done();
  const { page, limit, skip } = parsePagination(req.query);
  const filter = {};
  if (search) {
    const expression = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: expression }, { code: expression }];
  }
  const [colleges, total] = await Promise.all([
    College.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
    College.countDocuments(filter),
  ]);
  const collegeRows = await Promise.all(colleges.map(async (college) => {
    const [users, orders, lastOrder] = await Promise.all([
      User.countDocuments({ college: college._id }),
      Order.countDocuments({ college: college._id }),
      Order.findOne({ college: college._id }).sort({ createdAt: -1 }).select('createdAt'),
    ]);
    let status = 'active';
    if (!college.isActive) status = 'suspended';
    else if (college.registeredVia === 'self' && !college.activated) status = 'trial';
    return {
      id: college._id,
      name: college.name,
      code: college.code,
      city: college.city || '',
      status,
      isActive: college.isActive,
      registeredVia: college.registeredVia,
      counts: { users, orders },
      lastOrderAt: college.lastOrderAt || lastOrder?.createdAt || null,
    };
  }));
  res.json({ success: true, colleges: collegeRows, pagination: paginationMeta(total, page, limit) });
});

const overview = asyncHandler(async (req, res) => {
  const [total, active, suspended, trial, activated, users, orders, today] = await Promise.all([
    College.countDocuments(),
    College.countDocuments({ isActive: true }),
    College.countDocuments({ isActive: false }),
    College.countDocuments({ registeredVia: 'self', activated: false }),
    College.countDocuments({ activated: true }),
    User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: new Date(new Date().setHours(0, 0, 0, 0)) } }),
  ]);
  const usersByRole = {};
  users.forEach((row) => { usersByRole[row._id] = row.count; });
  res.json({
    success: true,
    counts: {
      colleges: { total, active, suspended, trial, activated },
      usersByRole,
      orders: { total: orders, today },
    },
  });
});

const setCollegeStatus = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.collegeId, 'collegeId');
  const v = new Validator();
  const isActive = v.boolean(bodyOf(req), 'isActive', { required: true });
  const reason = v.string(bodyOf(req), 'reason', { max: 300 });
  v.done();
  if (!isActive && (!reason || reason.trim().length === 0)) {
    throw ApiError.badRequest('A suspension reason is required');
  }
  const college = await College.findByIdAndUpdate(
    req.params.collegeId,
    { $set: { isActive, suspendedReason: isActive ? '' : reason } },
    { new: true, runValidators: true }
  );
  if (!college) throw ApiError.notFound('College not found');
  res.json({ success: true, college: { id: college._id, isActive: college.isActive, suspendedReason: college.suspendedReason } });
});

module.exports = { createCollege, createCollegeAdmin, listColleges, overview, setCollegeStatus };
