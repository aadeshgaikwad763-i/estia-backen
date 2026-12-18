const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const env = require('../config/env');
const User = require('../models/User');
const AdminAuditLog = require('../models/AdminAuditLog');
const College = require('../models/College');
const RefreshToken = require('../models/RefreshToken');
const {
  signAccessToken,
  verifyAccessToken, // eslint-disable-line no-unused-vars
  generateRefreshToken,
  hashToken,
  generateFamilyId,
  refreshTokenExpiryDate,
} = require('../utils/tokens');
const { TENANT_ROLES, ADMIN_CREATABLE_ROLES } = require('../config/roles');
const { Validator, bodyOf } = require('../utils/validate');
const { supportsTransactions, withTransaction } = require('../utils/mongoTransactions');
const firebaseIdentity = require('../services/firebaseIdentity');
const { trialBlock } = require('../services/collegeTrial');
const orders = require('../services/orderService');

const FIREBASE_PROVIDERS = ['google'];

// A delivery person signing in has come online: give READY orders that had nobody a fresh chance.
function retryAutoAssignOnLogin(user) {
  if (user.role !== TENANT_ROLES.DELIVERY) return;
  orders.assignPendingOrders(user.college._id || user.college).catch(() => {});
}

function getFirebaseMethods(user) {
  const providers = new Set((user.firebaseAuth || []).flatMap((identity) => identity.providers));
  return { google: providers.has('google') };
}

function logAdminUserAuditError(...args) {
  if (env.nodeEnv !== 'test') {
    // eslint-disable-next-line no-console
    console.error(...args);
  }
}

async function issueTokenPair(user, { family, createdByIp } = {}) {
  const accessToken = signAccessToken(user);

  const rawRefreshToken = generateRefreshToken();
  const tokenFamily = family || generateFamilyId();

  await RefreshToken.create({
    user: user._id,
    college: user.college._id || user.college,
    tokenHash: hashToken(rawRefreshToken),
    family: tokenFamily,
    expiresAt: refreshTokenExpiryDate(),
    createdByIp: createdByIp || null,
  });

  return { accessToken, refreshToken: rawRefreshToken, family: tokenFamily };
}

/**
 * POST /api/auth/register  (PUBLIC)
 *
 * SECURITY: this is the only route an unauthenticated caller can use to
 * create an account, and it is hard-coded to TENANT_ROLES.STUDENT. Any
 * `role` / `platformRole` field present in the request body is simply
 * never read - there is no code path here that could honor it, so no
 * amount of payload crafting can self-elevate a public registration into
 * teacher/admin/canteen/delivery or a platform admin.
 */
const register = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 100 });
  const email = v.email(body, 'email', { required: true });
  const password = v.secret(body, 'password', { required: true, min: 8, max: 128 });
  const collegeCode = v.string(body, 'collegeCode', { required: true, max: 20 });
  const firebaseIdToken = v.string(body, 'firebaseIdToken', { required: true, max: 8192 });
  v.done();

  const identity = await firebaseIdentity.verifyFirebaseIdentity(firebaseIdToken, 'password');
  if (identity.email !== email) {
    throw ApiError.unauthorized('The verified Firebase email must match the registration email');
  }

  const college = await College.findOne({ code: collegeCode.toUpperCase(), isActive: true });
  if (!college) {
    const err = ApiError.badRequest('Unknown or inactive college code');
    err.code = 'COLLEGE_INACTIVE';
    throw err;
  }

  if (college.requireStudentApproval) {
    // trial limit still applies before creating an approval-pending account
  }
  const studentCount = await User.countDocuments({ college: college._id, role: TENANT_ROLES.STUDENT });
  const trialFailure = trialBlock(college, studentCount);
  if (trialFailure) {
    const err = trialFailure.code === 'TRIAL_LIMIT_REACHED'
      ? ApiError.forbidden(trialFailure.message)
      : ApiError.forbidden(trialFailure.message);
    err.code = trialFailure.code;
    throw err;
  }

  const existing = await User.findOne({ email });
  if (existing) {
    throw ApiError.conflict('An account with this email already exists');
  }

  const passwordHash = await User.hashPassword(password);
  const user = await User.create({
    name,
    email,
    passwordHash,
    role: TENANT_ROLES.STUDENT, // forced - see comment above
    college: college._id,
    approvalStatus: college.requireStudentApproval ? 'pending' : 'approved',
    emailVerified: identity.emailVerified,
    firebaseAuth: [{ uid: identity.uid, providers: ['password'] }],
  });
  if (!identity.emailVerified) {
    res.status(202).json({
      success: true,
      verificationRequired: true,
      message: 'Check your inbox and verify your email before signing in.',
      user: user.toSafeJSON(),
    });
    return;
  }
  if (college.requireStudentApproval) {
    res.status(202).json({
      success: true,
      pendingApproval: true,
      message: 'Waiting for approval by your college admin',
      user: user.toSafeJSON(),
    });
    return;
  }
  user.college = college; // populate for token signing convenience

  const tokens = await issueTokenPair(user, { createdByIp: req.ip });

  res.status(201).json({
    success: true,
    user: user.toSafeJSON(),
    ...tokens,
  });
});

/**
 * POST /api/auth/staff  (authenticate + authorize('admin'))
 *
 * SECURITY: the target college is ALWAYS req.tenant.collegeId (the
 * authenticated admin's own, DB-resolved college) - any collegeId supplied
 * in the request body is ignored. This is what stops a College A admin
 * from creating/attaching a staff account to College B, even if they
 * explicitly try to.
 */
const createStaff = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 100 });
  const email = v.email(body, 'email', { required: true });
  const password = v.secret(body, 'password', { required: true, min: 8, max: 128 });
  const role = v.oneOf(body, 'role', ADMIN_CREATABLE_ROLES, { required: true });
  let phone;
  if (body.phone !== undefined && body.phone !== '') {
    phone = v.string(body, 'phone', {
      required: false,
      min: 10,
      max: 10,
      pattern: /^[6-9]\d{9}$/,
      patternMessage: 'phone must be a valid 10-digit Indian mobile number',
    });
  }
  v.done();

  const existing = await User.findOne({ email });
  if (existing) {
    throw ApiError.conflict('An account with this email already exists');
  }

  const passwordHash = await User.hashPassword(password);
  const userData = {
    name,
    email,
    passwordHash,
    role,
    college: req.tenant.collegeId, // NEVER req.body.collegeId
  };
  if (phone) userData.phone = phone;
  const audit = (created, session) => AdminAuditLog.scopedCreate(req.tenant.collegeId, {
    actor: req.user._id,
    target: created._id,
    action: 'USER_CREATED',
    changes: {
      name: { from: null, to: name },
      email: { from: null, to: email },
      role: { from: null, to: role },
    },
  }, session ? { session } : {});

  let user;
  if (supportsTransactions()) {
    user = await withTransaction(async (session) => {
      const alreadyExists = await User.findOne({ email }).session(session);
      if (alreadyExists) throw ApiError.conflict('An account with this email already exists');
      const [created] = await User.create([userData], { session });
      await audit(created, session);
      return created;
    });
  } else {
    user = await User.create(userData);
    try {
      await audit(user);
    } catch (err) {
      try {
        const deleted = await User.deleteOne({ _id: user._id, college: req.tenant.collegeId });
        if (deleted.deletedCount !== 1) throw new Error('created user could not be found for compensation');
      } catch (rollbackError) {
        logAdminUserAuditError('[admin] failed to compensate staff creation after audit error', rollbackError.message);
      }
      throw err;
    }
  }

  res.status(201).json({ success: true, user: user.toSafeJSON() });
});

/**
 * POST /api/auth/login  (PUBLIC)
 */
const login = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const email = v.email(body, 'email', { required: true });
  const password = v.secret(body, 'password', { required: true, min: 1, max: 128 });
  v.done();

  const user = await User.findOne({ email })
    .select('+passwordHash')
    .populate('college');

  // Constant-shape error regardless of which check fails, to avoid
  // leaking whether an email exists.
  const invalidCreds = () => ApiError.unauthorized('Invalid email or password');

  if (!user) throw invalidCreds();
  const ok = await user.comparePassword(password);
  if (!ok) throw invalidCreds();
  if (!user.isActive) throw ApiError.unauthorized('Account is deactivated');
  if (!user.college || !user.college.isActive) throw ApiError.unauthorized('College is deactivated');
  if (user.emailVerified === false) {
    const err = ApiError.forbidden('Please verify your email before signing in');
    err.code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }
  if (user.approvalStatus === 'pending') {
    const err = ApiError.forbidden('Waiting for approval by your college admin');
    err.code = 'PENDING_APPROVAL';
    throw err;
  }
  if (user.approvalStatus === 'rejected') throw ApiError.forbidden('Your account was rejected by your college admin');

  user.lastLoginAt = new Date();
  await user.save();
  retryAutoAssignOnLogin(user);

  const tokens = await issueTokenPair(user, { createdByIp: req.ip });

  res.json({ success: true, user: user.toSafeJSON(), ...tokens });
});

/**
 * POST /api/auth/firebase/login
 * Only resolves an identity previously linked to an ESTIA account.
 */
const firebaseLogin = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const provider = v.oneOf(body, 'provider', FIREBASE_PROVIDERS, { required: true });
  const idToken = v.string(body, 'idToken', { required: true, max: 8192 });
  v.done();

  const identity = await firebaseIdentity.verifyFirebaseIdentity(idToken, provider);
  const user = await User.findOne({ 'firebaseAuth.uid': identity.uid }).select('+firebaseAuth').populate('college');
  const linkedIdentity = user?.firebaseAuth.find(
    (entry) => entry.uid === identity.uid && entry.providers.includes(provider)
  );
  if (!user || !linkedIdentity) {
    throw ApiError.unauthorized('This sign-in method is not linked to an ESTIA account. Sign in with your existing account and link it from account security.');
  }
  if (!user.isActive) throw ApiError.unauthorized('Account is deactivated');
  if (!user.college || !user.college.isActive) throw ApiError.unauthorized('College is deactivated');
  if (user.emailVerified === false) {
    const err = ApiError.forbidden('Please verify your email before signing in');
    err.code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }

  user.lastLoginAt = new Date();
  await user.save();
  retryAutoAssignOnLogin(user);
  const tokens = await issueTokenPair(user, { createdByIp: req.ip });
  res.json({ success: true, user: user.toSafeJSON(), ...tokens });
});

/**
 * POST /api/auth/firebase/link
 * Requires both an active ESTIA session and a verified Firebase identity.
 */
const linkFirebaseIdentity = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const provider = v.oneOf(body, 'provider', FIREBASE_PROVIDERS, { required: true });
  const idToken = v.string(body, 'idToken', { required: true, max: 8192 });
  v.done();

  const identity = await firebaseIdentity.verifyFirebaseIdentity(idToken, provider);
  const user = await User.findById(req.user._id).select('+firebaseAuth');
  if (!user || !user.isActive) throw ApiError.unauthorized('Account is no longer active');

  const existingOwner = await User.findOne({ 'firebaseAuth.uid': identity.uid }).select('+firebaseAuth');
  if (existingOwner && existingOwner._id.toString() !== user._id.toString()) {
    throw ApiError.conflict('This Firebase identity is already linked to another ESTIA account');
  }

  if (identity.email) {
    const emailOwner = await User.findOne({ email: identity.email });
    if (emailOwner && emailOwner._id.toString() !== user._id.toString()) {
      throw ApiError.conflict('This Google account email belongs to another ESTIA account');
    }
  }

  const providerOwner = user.firebaseAuth.find((entry) => entry.providers.includes(provider));
  if (providerOwner && providerOwner.uid !== identity.uid) {
    throw ApiError.conflict('A different Google account is already linked');
  }

  let linkedIdentity = user.firebaseAuth.find((entry) => entry.uid === identity.uid);
  if (!linkedIdentity) {
    user.firebaseAuth.push({ uid: identity.uid, providers: [] });
    linkedIdentity = user.firebaseAuth[user.firebaseAuth.length - 1];
  }
  if (!linkedIdentity.providers.includes(provider)) linkedIdentity.providers.push(provider);
  if (identity.email === user.email) user.emailVerified = true;

  try {
    await user.save();
  } catch (error) {
    if (error.code === 11000) {
      throw ApiError.conflict('This Firebase identity is already linked to an ESTIA account');
    }
    throw error;
  }

  res.json({ success: true, methods: getFirebaseMethods(user) });
});

/**
 * GET /api/auth/firebase/methods
 */
const getLinkedFirebaseMethods = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('+firebaseAuth');
  if (!user || !user.isActive) throw ApiError.unauthorized('Account is no longer active');
  res.json({ success: true, methods: getFirebaseMethods(user) });
});

const verifyEmail = asyncHandler(async (req, res) => {
  const v = new Validator();
  const idToken = v.string(bodyOf(req), 'idToken', { required: true, max: 8192 });
  v.done();

  const identity = await firebaseIdentity.verifyEmailVerificationToken(idToken);
  const user = await User.findOne({
    email: identity.email,
    'firebaseAuth.uid': identity.uid,
  }).select('+firebaseAuth').populate('college');
  const linkedIdentity = user?.firebaseAuth.find(
    (entry) => entry.uid === identity.uid && entry.providers.includes('password')
  );
  if (!user || !linkedIdentity) {
    throw ApiError.unauthorized('This verified email is not linked to an ESTIA account');
  }
  if (!user.isActive) throw ApiError.unauthorized('Account is deactivated');
  if (!user.college || !user.college.isActive) throw ApiError.unauthorized('College is deactivated');
  if (user.approvalStatus === 'rejected') {
    throw ApiError.forbidden('Your account was rejected by your college admin');
  }

  user.emailVerified = true;
  await user.save();

  if (user.approvalStatus === 'pending') {
    res.status(202).json({
      success: true,
      pendingApproval: true,
      message: 'Your email is verified. Waiting for approval by your college admin.',
      user: user.toSafeJSON(),
    });
    return;
  }

  user.lastLoginAt = new Date();
  await user.save();
  retryAutoAssignOnLogin(user);
  const tokens = await issueTokenPair(user, { createdByIp: req.ip });
  res.json({ success: true, user: user.toSafeJSON(), ...tokens });
});

/**
 * POST /api/auth/refresh  (PUBLIC - authenticated via the refresh token itself)
 *
 * Implements rotation + reuse detection:
 *  - the presented token is hashed and looked up by hash (raw value is
 *    never stored, so this is the only way to find it)
 *  - if it's already revoked, that means it was already used once before
 *    (or was proactively revoked) - presenting it again is treated as
 *    token theft, and the ENTIRE token family is revoked, forcing a fresh
 *    login on every device sharing that family
 *  - otherwise it is atomically revoked and replaced with a new token in
 *    the same family
 */
const refresh = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const rawToken = v.string(body, 'refreshToken', { required: true, max: 512 });
  v.done();

  const tokenHash = hashToken(rawToken);
  const now = new Date();

  // CONCURRENCY SAFETY: the old read-then-write sequence let two simultaneous
  // requests carrying the SAME token both pass the "is it revoked?" check and
  // both receive a fresh token pair (a forked session). Now the claim is ONE
  // atomic compare-and-set: only the request that flips revokedAt from null
  // wins; every other concurrent/replayed request gets `null` back.
  const claimed = await RefreshToken.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: now } },
    { $set: { revokedAt: now } },
    { new: false }
  );

  if (!claimed) {
    const stored = await RefreshToken.findOne({ tokenHash });
    if (!stored) {
      throw ApiError.unauthorized('Invalid refresh token');
    }
    // Known token that is already revoked/rotated/expired => reuse detected.
    // Revoke the ENTIRE family as a precaution against token theft.
    await RefreshToken.updateMany(
      { family: stored.family, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    );
    throw ApiError.unauthorized('Refresh token is no longer valid - please log in again');
  }

  const user = await User.findById(claimed.user).populate('college');
  if (!user || !user.isActive || !user.college || !user.college.isActive) {
    throw ApiError.unauthorized('Account or college is no longer active');
  }
  if (user.approvalStatus === 'pending') {
    const err = ApiError.forbidden('Waiting for approval by your college admin');
    err.code = 'PENDING_APPROVAL';
    throw err;
  }
  if (user.approvalStatus === 'rejected') throw ApiError.forbidden('Your account was rejected by your college admin');
  if (user.emailVerified === false) {
    const err = ApiError.forbidden('Please verify your email before signing in');
    err.code = 'EMAIL_NOT_VERIFIED';
    throw err;
  }

  let tokens;
  try {
    tokens = await issueTokenPair(user, { family: claimed.family, createdByIp: req.ip });
  } catch (err) {
    // Could not mint the replacement (e.g. DB hiccup): give the old token back
    // so the client's session is not lost because of OUR failure.
    await RefreshToken.updateOne({ _id: claimed._id, revokedAt: now }, { $set: { revokedAt: null } }).catch(() => {});
    throw err;
  }

  await RefreshToken.updateOne(
    { _id: claimed._id },
    { $set: { replacedByTokenHash: hashToken(tokens.refreshToken) } }
  );

  res.json({ success: true, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken });
});

/**
 * POST /api/auth/logout  (PUBLIC - operates on the presented refresh token)
 */
const logout = asyncHandler(async (req, res) => {
  const { refreshToken: rawToken } = bodyOf(req);
  if (typeof rawToken === 'string' && rawToken.length > 0 && rawToken.length <= 512) {
    const tokenHash = hashToken(rawToken);
    await RefreshToken.updateOne({ tokenHash, revokedAt: null }, { $set: { revokedAt: new Date() } });
  }
  res.json({ success: true, message: 'Logged out' });
});

/**
 * POST /api/auth/logout-all  (authenticate)
 * Revokes every active refresh token for the current user, across every
 * family/device.
 */
const logoutAll = asyncHandler(async (req, res) => {
  await RefreshToken.updateMany(
    { user: req.user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } }
  );
  res.json({ success: true, message: 'All sessions revoked' });
});

/**
 * GET /api/auth/me  (authenticate)
 */
const me = asyncHandler(async (req, res) => {
  res.json({ success: true, user: req.user.toSafeJSON() });
});

/**
 * PATCH /api/auth/me  (authenticate) - profile management.
 * Name and delivery-staff phone are editable. email, role and college can
 * never be changed here.
 */
const updateMe = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const name = v.string(body, 'name', { required: true, max: 100 });
  let phone;
  if (req.user.role === TENANT_ROLES.DELIVERY && body.phone !== undefined) {
    if (body.phone === '') {
      phone = null;
    } else {
      phone = v.string(body, 'phone', {
        required: false,
        min: 10,
        max: 10,
        pattern: /^[6-9]\d{9}$/,
        patternMessage: 'phone must be a valid 10-digit Indian mobile number',
      });
    }
  }
  v.done();
  req.user.name = name;
  if (phone === null) req.user.phone = undefined;
  else if (phone !== undefined) req.user.phone = phone;
  await req.user.save();
  res.json({ success: true, user: req.user.toSafeJSON() });
});

/**
 * POST /api/auth/change-password  (authenticate)
 * Body: { currentPassword, newPassword }
 * The current password must be correct; the new one must be 8-128 chars with
 * at least one letter and one digit and differ from the current one. All
 * existing refresh tokens are revoked and a fresh token pair is returned so
 * the calling device stays signed in while every other device is logged out.
 */
const changePassword = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const currentPassword = v.secret(body, 'currentPassword', { required: true, min: 1, max: 128 });
  const newPassword = v.secret(body, 'newPassword', { required: true, min: 8, max: 128 });
  if (newPassword && (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword))) {
    v.add('newPassword', 'newPassword must contain at least one letter and one digit');
  }
  v.done();

  const user = await User.findById(req.user._id).select('+passwordHash').populate('college');
  if (!user || !(await user.comparePassword(currentPassword))) {
    throw ApiError.unauthorized('Current password is incorrect');
  }
  if (currentPassword === newPassword) {
    throw ApiError.badRequest('Validation failed', [
      { field: 'newPassword', message: 'newPassword must be different from the current password' },
    ]);
  }

  user.passwordHash = await User.hashPassword(newPassword);
  await user.save();
  await RefreshToken.updateMany({ user: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  const tokens = await issueTokenPair(user, { createdByIp: req.ip });
  res.json({ success: true, message: 'Password changed', ...tokens });
});

module.exports = {
  register,
  login,
  firebaseLogin,
  linkFirebaseIdentity,
  getLinkedFirebaseMethods,
  verifyEmail,
  refresh,
  logout,
  logoutAll,
  me,
  updateMe,
  changePassword,
  createStaff,
  issueTokenPair,
};
