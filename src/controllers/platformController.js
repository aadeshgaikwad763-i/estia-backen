const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const College = require('../models/College');
const User = require('../models/User');
const { TENANT_ROLES } = require('../config/roles');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');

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

  const college = await College.create({ name, code: normalizedCode, address: address || '' });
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
  const colleges = await College.find().sort({ createdAt: -1 });
  res.json({ success: true, colleges });
});

module.exports = { createCollege, createCollegeAdmin, listColleges };
