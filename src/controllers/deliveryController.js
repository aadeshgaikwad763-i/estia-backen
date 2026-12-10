const asyncHandler = require('../utils/asyncHandler');
const Order = require('../models/Order');
const orders = require('../services/orderService');
const { Validator, bodyOf, requireObjectIdParam } = require('../utils/validate');
const { parsePagination, paginationMeta } = require('../utils/pagination');
const { ORDER_STATUS, DELIVERY_ACTIVE_STATUSES } = require('../config/constants');
const { getBusinessDayRange } = require('../utils/businessTime');

// Every query below is pinned to assignedDelivery = the logged-in user, so a
// delivery person can never list or open someone else's assignment.

// GET /api/delivery/orders?page=&limit=   (delivery) - my current (not yet delivered) assignments
const listAssigned = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = { assignedDelivery: req.user._id, status: { $in: DELIVERY_ACTIVE_STATUSES } };
  const { collegeId } = req.tenant;

  const [list, total] = await Promise.all([
    orders.populateOrder(Order.scopedFind(collegeId, filter, null, { sort: { assignedAt: 1, _id: 1 }, skip, limit })),
    Order.scopedCount(collegeId, filter),
  ]);
  res.json({ success: true, orders: list, pagination: paginationMeta(total, page, limit) });
});

// GET /api/delivery/orders/:id   (delivery) - assignment details; 404 unless assigned to me
const getAssignment = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const accessible = await orders.getAccessibleOrder(req.tenant.collegeId, req.params.id, req.user);
  const order = await orders.loadPopulated(req.tenant.collegeId, accessible._id);
  res.json({ success: true, order });
});

function deliveryAction(to) {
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

const markPickedUp = deliveryAction(ORDER_STATUS.PICKED_UP);
const markDelivered = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const code = v.string(body, 'pickupCode', {
    required: true,
    min: 4,
    max: 4,
    pattern: /^\d{4}$/,
    patternMessage: 'pickupCode must be exactly 4 digits',
  });
  v.done();

  const updated = await orders.verifyPickupCodeAndDeliver({
    collegeId: req.tenant.collegeId,
    orderId: req.params.id,
    code,
    actor: req.user,
  });
  const order = await orders.loadPopulated(req.tenant.collegeId, updated._id);
  res.json({ success: true, order });
});

// GET /api/delivery/history?page=&limit=   (delivery) - orders I delivered, newest first
const history = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query);
  const filter = { assignedDelivery: req.user._id, status: ORDER_STATUS.DELIVERED };
  const { collegeId } = req.tenant;

  const [list, total] = await Promise.all([
    orders.populateOrder(Order.scopedFind(collegeId, filter, null, { sort: { deliveredAt: -1, _id: -1 }, skip, limit })),
    Order.scopedCount(collegeId, filter),
  ]);
  res.json({ success: true, orders: list, pagination: paginationMeta(total, page, limit) });
});

// GET /api/delivery/dashboard   (delivery) - my own numbers only
const dashboard = asyncHandler(async (req, res) => {
  const { collegeId } = req.tenant;
  const mine = { assignedDelivery: req.user._id };
  const day = getBusinessDayRange(new Date());
  const [assigned, pickedUp, deliveredTotal, deliveredToday] = await Promise.all([
    Order.scopedCount(collegeId, { ...mine, status: ORDER_STATUS.ASSIGNED }),
    Order.scopedCount(collegeId, { ...mine, status: ORDER_STATUS.PICKED_UP }),
    Order.scopedCount(collegeId, { ...mine, status: ORDER_STATUS.DELIVERED }),
    Order.scopedCount(collegeId, { ...mine, status: ORDER_STATUS.DELIVERED, deliveredAt: { $gte: day.start, $lt: day.end } }),
  ]);
  res.json({
    success: true,
    stats: {
      date: day.date,
      assignedOrders: assigned,
      pickedUpOrders: pickedUp,
      activeOrders: assigned + pickedUp,
      deliveredToday,
      totalDelivered: deliveredTotal,
    },
  });
});

module.exports = { dashboard, listAssigned, getAssignment, markPickedUp, markDelivered, history };
