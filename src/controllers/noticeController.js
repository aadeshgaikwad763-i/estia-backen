const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const Notice = require('../models/Notice');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');

/**
 * This controller is the reference implementation future modules
 * (teacher-app, admin-canteen, delivery, ...) should copy: every single
 * data-access call goes through the `scoped*` statics from
 * utils/tenantScope.js and passes req.tenant.collegeId - never
 * req.body.collegeId / req.query.collegeId / req.params.collegeId. That
 * value only ever comes from `authenticate`, which resolved it from the
 * database.
 */

// GET /api/notices  (authenticate)
const listNotices = asyncHandler(async (req, res) => {
  const notices = await Notice.scopedFind(req.tenant.collegeId, {}, null, { sort: { createdAt: -1 } });
  res.json({ success: true, notices });
});

// GET /api/notices/:id  (authenticate)
const getNotice = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const notice = await Notice.scopedFindById(req.tenant.collegeId, req.params.id);
  // A College-B caller supplying a College-A notice id lands here with a
  // plain 404 - the query above never matched a document, because the
  // filter always includes college: req.tenant.collegeId. There is no way
  // to distinguish "wrong id" from "right id, wrong tenant" from the
  // outside, which is exactly what we want.
  if (!notice) throw ApiError.notFound('Notice not found');
  res.json({ success: true, notice });
});

// POST /api/notices  (authenticate + authorize('teacher','admin'))
const createNotice = asyncHandler(async (req, res) => {
  const input = bodyOf(req);
  const v = new Validator();
  const title = v.string(input, 'title', { required: true, max: 200 });
  const body = v.string(input, 'body', { required: true, max: 5000 });
  v.done();
  // Even if req.body.college / req.body.collegeId is present, scopedCreate
  // overwrites it with req.tenant.collegeId - see utils/tenantScope.js.
  const notice = await Notice.scopedCreate(req.tenant.collegeId, {
    title,
    body,
    createdBy: req.user._id,
    college: input.college, // intentionally passed through to prove it gets overridden
  });
  res.status(201).json({ success: true, notice });
});

// PUT /api/notices/:id  (authenticate + authorize('teacher','admin'))
const updateNotice = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const input = bodyOf(req);
  const v = new Validator();
  const title = v.string(input, 'title', { max: 200 });
  const body = v.string(input, 'body', { max: 5000 });
  v.done();
  const update = {};
  if (title !== undefined) update.title = title;
  if (body !== undefined) update.body = body;
  if (Object.keys(update).length === 0) throw ApiError.badRequest('Provide title and/or body to update');

  const notice = await Notice.scopedUpdateById(req.tenant.collegeId, req.params.id, update);
  if (!notice) throw ApiError.notFound('Notice not found');
  res.json({ success: true, notice });
});

// DELETE /api/notices/:id  (authenticate + authorize('admin'))
const deleteNotice = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const notice = await Notice.scopedDeleteById(req.tenant.collegeId, req.params.id);
  if (!notice) throw ApiError.notFound('Notice not found');
  res.json({ success: true, message: 'Notice deleted' });
});

module.exports = { listNotices, getNotice, createNotice, updateNotice, deleteNotice };
