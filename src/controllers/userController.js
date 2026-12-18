const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const AdminAuditLog = require('../models/AdminAuditLog');
const College = require('../models/College');
const User = require('../models/User');
const { ALL_TENANT_ROLES, TENANT_ROLES } = require('../config/roles');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');
const { parsePagination, paginationMeta, escapeRegex } = require('../utils/pagination');
const { withTransaction } = require('../utils/mongoTransactions');
const orders = require('../services/orderService');

const PATCHABLE_FIELDS = new Set(['name', 'email', 'role']);

const listUsers = asyncHandler(async (req, res) => {
  const v = new Validator();
  const role = v.oneOf(req.query, 'role', ALL_TENANT_ROLES);
  const status = v.oneOf(req.query, 'status', ['active', 'inactive']);
  const approvalStatus = v.oneOf(req.query, 'approvalStatus', ['approved', 'pending', 'rejected']);
  const search = v.string(req.query, 'search', { max: 100 });
  const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
  const { page, limit, skip } = hasPagination
    ? parsePagination(req.query)
    : { page: 1, limit: 0, skip: 0 };
  v.done();

  const filter = {};
  if (role) filter.role = role;
  if (status) filter.isActive = status === 'active';
  if (approvalStatus) filter.approvalStatus = approvalStatus;
  if (search) {
    const expression = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: expression }, { email: expression }];
  }

  const options = { sort: { createdAt: -1, _id: -1 } };
  if (hasPagination) Object.assign(options, { skip, limit });
  const [users, total] = await Promise.all([
    User.scopedFind(req.tenant.collegeId, filter, null, options),
    User.scopedCount(req.tenant.collegeId, filter),
  ]);
  res.json({
    success: true,
    users: users.map((user) => user.toSafeJSON()),
    pagination: paginationMeta(total, page, hasPagination ? limit : Math.max(total, 1)),
  });
});

const getUser = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const user = await User.scopedFindById(req.tenant.collegeId, req.params.id);
  if (!user) throw ApiError.notFound('User not found');
  res.json({ success: true, user: user.toSafeJSON() });
});

const getUserAudit = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const collegeId = req.tenant.collegeId;
  const user = await User.scopedFindById(collegeId, req.params.id);
  if (!user) throw ApiError.notFound('User not found');
  const { page, limit, skip } = parsePagination(req.query);
  const [records, total] = await Promise.all([
    AdminAuditLog.scopedFind(
      collegeId,
      { target: user._id },
      null,
      { sort: { createdAt: -1, _id: -1 }, skip, limit }
    ).populate('actor', 'name email'),
    AdminAuditLog.scopedCount(collegeId, { target: user._id }),
  ]);
  res.json({
    success: true,
    entries: records.map((record) => ({
      id: record._id,
      action: record.action,
      changes: record.changes,
      actor: record.actor ? { id: record.actor._id, name: record.actor.name, email: record.actor.email } : null,
      createdAt: record.createdAt,
    })),
    pagination: paginationMeta(total, page, limit),
  });
});

async function updateUserInTransaction({ req, targetId, updates, action }) {
  const collegeId = req.tenant.collegeId;
  return withTransaction(async (session) => {
    const guard = await College.updateOne(
      { _id: collegeId },
      { $inc: { adminUserRevision: 1 } },
      { session }
    );
    if (guard.matchedCount !== 1) throw ApiError.notFound('College not found');

    const target = await User.findOne({ _id: targetId, college: collegeId }).session(session);
    if (!target) throw ApiError.notFound('User not found');
    if (target.platformRole) throw ApiError.forbidden('Platform administrator accounts cannot be changed here');
    if (String(target._id) === String(req.user._id) && Object.hasOwn(updates, 'role')) {
      throw ApiError.forbidden('You cannot change your own role');
    }

    const changes = {};
    for (const [field, value] of Object.entries(updates)) {
      if (target[field] !== value) changes[field] = { from: target[field], to: value };
    }
    if (Object.keys(changes).length === 0) return target;

    const nextRole = updates.role ?? target.role;
    const nextActive = updates.isActive ?? target.isActive;
    const wasActiveAdmin = target.role === 'admin' && target.isActive;
    const remainsActiveAdmin = nextRole === 'admin' && nextActive;
    if (wasActiveAdmin && !remainsActiveAdmin) {
      const activeAdmins = await User.countDocuments({
        college: collegeId,
        role: 'admin',
        isActive: true,
      }).session(session);
      if (activeAdmins <= 1) {
        throw ApiError.conflict('The last active admin cannot be deactivated or demoted');
      }
    }

    const updated = await User.findOneAndUpdate(
      { _id: target._id, college: collegeId },
      { $set: updates },
      { new: true, runValidators: true, session }
    );
    if (!updated) throw ApiError.notFound('User not found');

    await AdminAuditLog.scopedCreate(collegeId, {
      actor: req.user._id,
      target: updated._id,
      action,
      changes,
    }, { session });
    return updated;
  });
}

const updateUser = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const unknownFields = Object.keys(body).filter((field) => !PATCHABLE_FIELDS.has(field));
  unknownFields.forEach((field) => v.add(field, `${field} cannot be changed through this endpoint`));
  const updates = {};
  if (body.name !== undefined) updates.name = v.string(body, 'name', { required: true, min: 2, max: 100 });
  if (body.email !== undefined) updates.email = v.email(body, 'email', { required: true });
  if (body.role !== undefined) updates.role = v.oneOf(body, 'role', ALL_TENANT_ROLES, { required: true });
  if (Object.keys(body).length === 0) v.add('body', 'At least one permitted field is required');
  v.done();

  const user = await updateUserInTransaction({
    req,
    targetId: req.params.id,
    updates,
    action: 'USER_UPDATED',
  });
  res.json({ success: true, user: user.toSafeJSON() });
});

const setUserActive = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  if (Object.keys(body).some((field) => field !== 'isActive')) {
    v.add('body', 'Only isActive can be changed through this endpoint');
  }
  const isActive = v.boolean(body, 'isActive', { required: true });
  v.done();

  const user = await updateUserInTransaction({
    req,
    targetId: req.params.id,
    updates: { isActive },
    action: isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
  });
  // A re-activated delivery person is available again: retry READY orders that had nobody.
  if (isActive && user.role === TENANT_ROLES.DELIVERY) orders.assignPendingOrders(req.tenant.collegeId).catch(() => {});
  res.json({ success: true, user: user.toSafeJSON() });
});

const setApprovalStatus = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const target = await User.findOne({ _id: req.params.id, college: req.tenant.collegeId });
  if (!target) throw ApiError.notFound('User not found');
  if (target.platformRole) throw ApiError.forbidden('Platform administrator accounts cannot be changed here');
  const status = req.approvalStatus;
  const updated = await User.findOneAndUpdate(
    { _id: target._id, college: req.tenant.collegeId },
    { $set: { approvalStatus: status } },
    { new: true, runValidators: true }
  );
  await AdminAuditLog.scopedCreate(req.tenant.collegeId, {
    actor: req.user._id,
    target: updated._id,
    action: status === 'approved' ? 'USER_APPROVED' : 'USER_REJECTED',
    changes: { approvalStatus: { from: target.approvalStatus || 'approved', to: status } },
  });
  res.json({ success: true, user: updated.toSafeJSON() });
});

const approveUser = asyncHandler(async (req, res) => {
  req.approvalStatus = 'approved';
  return setApprovalStatus(req, res);
});

const rejectUser = asyncHandler(async (req, res) => {
  req.approvalStatus = 'rejected';
  return setApprovalStatus(req, res);
});

module.exports = { listUsers, getUser, getUserAudit, updateUser, setUserActive, approveUser, rejectUser };
