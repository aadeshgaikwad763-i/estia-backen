const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const env = require('../config/env');
const College = require('../models/College');
const User = require('../models/User');
const firebaseIdentity = require('../services/firebaseIdentity');
const { Validator, bodyOf } = require('../utils/validate');
const { generateCollegeCode } = require('../utils/collegeCode');
const { TENANT_ROLES } = require('../config/roles');
const { escapeRegex } = require('../utils/pagination');
const { issueTokenPair } = require('./authController');

const registerCollege = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const collegeName = v.string(body, 'collegeName', { required: true, min: 2, max: 120 });
  const city = v.string(body, 'city', { required: true, min: 2, max: 100 });
  const adminName = v.string(body, 'adminName', { required: true, min: 2, max: 100 });
  const email = v.email(body, 'email', { required: true });
  const password = v.secret(body, 'password', { required: true, min: 8, max: 128 });
  const firebaseIdToken = v.string(body, 'firebaseIdToken', { required: true, max: 8192 });
  const confirmDuplicateName = v.boolean(body, 'confirmDuplicateName');
  if (password && (!/[A-Za-z]/.test(password) || !/\d/.test(password))) {
    v.add('password', 'password must contain at least one letter and one digit');
  }
  v.done();

  const identity = await firebaseIdentity.verifyFirebaseIdentity(firebaseIdToken, 'phone');
  if (!identity.phoneNumber) throw ApiError.unauthorized('A verified mobile number is required');

  if (await User.findOne({ email })) {
    throw ApiError.conflict('An account with this email already exists');
  }
  if (await User.findOne({ 'firebaseAuth.uid': identity.uid })) {
    throw ApiError.conflict('This phone number is already linked to an ESTIA account');
  }
  if (await College.findOne({ ownerPhone: identity.phoneNumber })) {
    throw ApiError.conflict('This phone number already owns a college');
  }
  if (await User.findOne({ 'firebaseAuth.phoneNumber': identity.phoneNumber })) {
    throw ApiError.conflict('This phone number is already linked to an ESTIA account');
  }

  const normalizedName = collegeName.toLowerCase().replace(/\s+/g, ' ').trim();
  const duplicateNamePattern = escapeRegex(normalizedName).replace(/ /g, '\\s+');
  const duplicate = await College.findOne({
    name: new RegExp(`^${duplicateNamePattern}$`, 'i'),
  });
  if (duplicate && confirmDuplicateName !== true) {
    const err = ApiError.conflict('A college with this name may already exist. Confirm that you want to continue.');
    err.code = 'COLLEGE_NAME_EXISTS';
    throw err;
  }

  let college;
  try {
    let code;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      code = generateCollegeCode(collegeName);
      if (!(await College.findOne({ code }))) break;
      code = null;
    }
    if (!code) throw ApiError.unavailable('Could not generate a unique college code');

    college = await College.create({
      name: collegeName,
      code,
      city,
      ownerPhone: identity.phoneNumber,
      ownerEmail: email,
      requireStudentApproval: false,
      activated: false,
      trialEndsAt: new Date(Date.now() + env.trialDays * 24 * 60 * 60 * 1000),
      studentLimit: env.trialStudentLimit,
      registeredVia: 'self',
      isActive: true,
    });

    const passwordHash = await User.hashPassword(password);
    let admin;
    try {
      admin = await User.create({
        name: adminName,
        email,
        passwordHash,
        role: TENANT_ROLES.ADMIN,
        college: college._id,
        platformRole: null,
        approvalStatus: 'approved',
        firebaseAuth: [{ uid: identity.uid, providers: ['phone'], phoneNumber: identity.phoneNumber }],
      });
    } catch (error) {
      await College.deleteOne({ _id: college._id });
      if (error.code === 11000) throw ApiError.conflict('This email or phone number is already used');
      throw error;
    }

    admin.college = college;
    const tokens = await issueTokenPair(admin, { createdByIp: req.ip });
    res.status(201).json({
      success: true,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: admin.toSafeJSON(),
      college: { id: college._id, name: college.name, code: college.code },
    });
  } catch (error) {
    if (college) {
      await College.deleteOne({ _id: college._id });
    }
    throw error;
  }
});

module.exports = { registerCollege };
