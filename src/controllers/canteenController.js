const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const Order = require('../models/Order');
const User = require('../models/User');
const orders = require('../services/orderService');
const { getDashboard, getSalesReport, getFoodStats, getFoodRatings } = require('../services/reportService');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');
const { parsePagination, paginationMeta, escapeRegex } = require('../utils/pagination');
const { parseBusinessDate } = require('../utils/businessTime');
const { TENANT_ROLES } = require('../config/roles');
const { ORDER_STATUS, ALL_ORDER_STATUSES, ACTIVE_STATUSES } = require('../config/constants');

// GET /api/canteen/dashboard?date=YYYY-MM-DD   (canteen | admin)
const dashboard = asyncHandler(async (req, res) => {
  const v = new Validator();
  const date = v.string(req.query, 'date', { max: 10 });
  v.done();
  if (date && !parseBusinessDate(date)) {
    throw ApiError.badRequest('Validation failed', [{ field: 'date', message: 'date must be a real date in YYYY-MM-DD format' }]);
  }
  const stats = await getDashboard(req.tenant.collegeId, { date });
  res.json({ success: true, stats });
});

function parseRange(v, q) {
  const fromStr = v.string(q, 'from', { max: 10 });
  const toStr = v.string(q, 'to', { max: 10 });
  v.done();
  let from;
  let to;
  if (fromStr) {
    const d = parseBusinessDate(fromStr);
    if (!d) throw ApiError.badRequest('Validation failed', [{ field: 'from', message: 'from must be YYYY-MM-DD' }]);
    from = d.start;
  }
  if (toStr) {
    const d = parseBusinessDate(toStr);
    if (!d) throw ApiError.badRequest('Validation failed', [{ field: 'to', message: 'to must be YYYY-MM-DD' }]);
    to = d.end; // inclusive of the whole `to` day
  }
  if (from && to && from >= to) {
    throw ApiError.badRequest('Validation failed', [{ field: 'from', message: 'from must be before to' }]);
  }
  return { from, to };
}

// GET /api/canteen/reports/sales?period=daily|monthly&from=YYYY-MM-DD&to=YYYY-MM-DD   (canteen | admin)
const salesReport = asyncHandler(async (req, res) => {
  const v = new Validator();
  const period = v.oneOf(req.query, 'period', ['daily', 'monthly']) || 'daily';
  const { from, to } = parseRange(v, req.query);
  const report = await getSalesReport(req.tenant.collegeId, { period, from, to });
  res.json({ success: true, report });
});

// GET /api/canteen/reports/foods?from=&to=&limit=   (canteen | admin) - best sellers
const foodReport = asyncHandler(async (req, res) => {
  const v = new Validator();
  const limit = v.int(req.query, 'limit', { min: 1, max: 50 }) || 10;
  const { from, to } = parseRange(v, req.query);
  const foods = await getFoodStats(req.tenant.collegeId, { from, to, limit });
  res.json({ success: true, foods });
});

const foodRatings = asyncHandler(async (req, res) => {
  const ratings = await getFoodRatings(req.tenant.collegeId);
  res.json({ success: true, ratings });
});

// view -> which statuses it covers, and sort direction
const VIEWS = {
  incoming: { statuses: [ORDER_STATUS.PLACED], sort: { createdAt: 1, _id: 1 } }, // oldest first = FIFO queue
  pending: { statuses: [ORDER_STATUS.PLACED], sort: { createdAt: 1, _id: 1 } }, // alias of incoming
  active: { statuses: ACTIVE_STATUSES, sort: { createdAt: 1, _id: 1 } },
  completed: { statuses: [ORDER_STATUS.DELIVERED], sort: { deliveredAt: -1, _id: -1 } },
  closed: { statuses: [ORDER_STATUS.REJECTED, ORDER_STATUS.CANCELLED], sort: { createdAt: -1, _id: -1 } },
  all: { statuses: null, sort: { createdAt: -1, _id: -1 } },
};

// GET /api/canteen/orders?view=&status=&date=&search=&page=&limit=   (canteen | admin)
const listOrders = asyncHandler(async (req, res) => {
  const q = req.query;
  const v = new Validator();
  const view = v.oneOf(q, 'view', Object.keys(VIEWS)) || 'all';
  const status = v.oneOf(q, 'status', ALL_ORDER_STATUSES);
  const date = v.string(q, 'date', { max: 10 });
  const search = v.string(q, 'search', { max: 40 });
  v.done();
  const { page, limit, skip } = parsePagination(q);

  const filter = {};
  if (status) filter.status = status;
  else if (VIEWS[view].statuses) filter.status = { $in: VIEWS[view].statuses };

  if (date) {
    const day = parseBusinessDate(date);
    if (!day) {
      throw ApiError.badRequest('Validation failed', [{ field: 'date', message: 'date must be a real date in YYYY-MM-DD format' }]);
    }
    filter.createdAt = { $gte: day.start, $lt: day.end };
  }
  if (search) filter.orderNumber = new RegExp(escapeRegex(search), 'i');

  const { collegeId } = req.tenant;
  const [list, total] = await Promise.all([
    orders.populateOrder(Order.scopedFind(collegeId, filter, null, { sort: VIEWS[view].sort, skip, limit })),
    Order.scopedCount(collegeId, filter),
  ]);
  res.json({ success: true, orders: list, pagination: paginationMeta(total, page, limit) });
});

function statusAction(to) {
  return asyncHandler(async (req, res) => {
    requireObjectIdParam(req.params.id);
    const body = bodyOf(req);
    const v = new Validator();
    const reason = v.string(body, 'reason', { max: 300 });
    v.done();

    const updated = await orders.transitionOrder({
      collegeId: req.tenant.collegeId,
      orderId: req.params.id,
      to,
      actor: req.user,
      reason,
    });
    const order = await orders.loadPopulated(req.tenant.collegeId, updated._id);
    res.json({ success: true, order });
  });
}

const acceptOrder = statusAction(ORDER_STATUS.ACCEPTED);
const rejectOrder = statusAction(ORDER_STATUS.REJECTED); // reason REQUIRED (enforced in orderService)
const startPreparing = statusAction(ORDER_STATUS.PREPARING);
const markReady = statusAction(ORDER_STATUS.READY);

// POST /api/canteen/orders/:id/assign - kept as an alias of POST /api/orders/:orderId/assign
const { assignDelivery } = require('./orderController');

// GET /api/canteen/delivery-staff   (canteen | admin) - people an order can be assigned to
const listDeliveryStaff = asyncHandler(async (req, res) => {
  const staff = await User.scopedFind(
    req.tenant.collegeId,
    { role: TENANT_ROLES.DELIVERY, isActive: true },
    null,
    { sort: { name: 1 } }
  );
  res.json({ success: true, deliveryStaff: staff.map((u) => u.toSafeJSON()) });
});

module.exports = {
  dashboard,
  salesReport,
  foodReport,
  foodRatings,
  listOrders,
  acceptOrder,
  rejectOrder,
  startPreparing,
  markReady,
  assignDelivery,
  listDeliveryStaff,
};
