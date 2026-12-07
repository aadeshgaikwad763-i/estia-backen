const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const Notification = require('../models/Notification');
const { Validator, requireObjectIdParam } = require('../utils/validate');
const { parsePagination, paginationMeta } = require('../utils/pagination');

// Every notification query is pinned to recipient = the logged-in user.

// GET /api/notifications?unread=true&page=&limit=
const listNotifications = asyncHandler(async (req, res) => {
  const v = new Validator();
  const unread = v.boolean(req.query, 'unread');
  v.done();
  const { page, limit, skip } = parsePagination(req.query);

  const filter = { recipient: req.user._id };
  if (unread === true) filter.isRead = false;

  const { collegeId } = req.tenant;
  const [notifications, total, unreadCount] = await Promise.all([
    Notification.scopedFind(collegeId, filter, null, { sort: { createdAt: -1, _id: -1 }, skip, limit }),
    Notification.scopedCount(collegeId, filter),
    Notification.scopedCount(collegeId, { recipient: req.user._id, isRead: false }),
  ]);
  res.json({ success: true, notifications, unreadCount, pagination: paginationMeta(total, page, limit) });
});

// GET /api/notifications/unread-count
const unreadCount = asyncHandler(async (req, res) => {
  const count = await Notification.scopedCount(req.tenant.collegeId, { recipient: req.user._id, isRead: false });
  res.json({ success: true, unreadCount: count });
});

// PATCH /api/notifications/:id/read   (idempotent)
const markRead = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const { collegeId } = req.tenant;
  // 404 when it is not mine (or not in my college) - same as not existing.
  const existing = await Notification.scopedFindOne(collegeId, { _id: req.params.id, recipient: req.user._id });
  if (!existing) throw ApiError.notFound('Notification not found');
  if (existing.isRead) return res.json({ success: true, notification: existing });

  const notification = await Notification.scopedFindOneAndUpdate(
    collegeId,
    { _id: existing._id, recipient: req.user._id },
    { $set: { isRead: true, readAt: new Date() } }
  );
  return res.json({ success: true, notification });
});

// POST /api/notifications/read-all
const markAllRead = asyncHandler(async (req, res) => {
  const result = await Notification.scopedUpdateMany(
    req.tenant.collegeId,
    { recipient: req.user._id, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
  res.json({ success: true, updated: result.modifiedCount });
});

module.exports = { listNotifications, unreadCount, markRead, markAllRead };
