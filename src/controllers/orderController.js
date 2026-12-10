const asyncHandler = require('../utils/asyncHandler');
const Order = require('../models/Order');
const orders = require('../services/orderService');
const { Validator, bodyOf, requireObjectIdParam, isPlainObject } = require('../utils/validate');
const { parsePagination, paginationMeta } = require('../utils/pagination');
const { ORDER_STATUS, ALL_ORDER_STATUSES, ALL_LOCATION_KINDS, ORDER_LIMITS, CUSTOMER_ROLES } = require('../config/constants');

function parseItems(v, body) {
  const raw = body.items;
  if (!Array.isArray(raw) || raw.length === 0) {
    v.add('items', 'items must be a non-empty array');
    return [];
  }
  if (raw.length > ORDER_LIMITS.MAX_DISTINCT_ITEMS) {
    v.add('items', `an order can contain at most ${ORDER_LIMITS.MAX_DISTINCT_ITEMS} different items`);
    return [];
  }
  const items = [];
  raw.forEach((entry, i) => {
    if (!isPlainObject(entry)) {
      v.add(`items[${i}]`, 'each item must be an object { foodId, quantity }');
      return;
    }
    const sub = new Validator();
    const rawFoodId = sub.objectId(entry, 'foodId', { required: true });
    const foodId = rawFoodId?.toLowerCase();
    const quantity = sub.int(entry, 'quantity', { required: true, min: 1, max: ORDER_LIMITS.MAX_QUANTITY_PER_ITEM });
    sub.errors.forEach((e) => v.add(`items[${i}].${e.field}`, e.message));
    if (foodId !== undefined && quantity !== undefined) items.push({ foodId, quantity });
  });
  return items;
}

// Shared location structure (all modules):
//   { building?, floor?, room?, kind?: "lab"|"room", name?, notes?|instructions? }
// Legacy { kind, name, notes } still works. Either `name` or `room` is required;
// a missing name is derived from room, a missing room is left empty.
function parseLocation(v, body) {
  const raw = body.location;
  if (!isPlainObject(raw)) {
    v.add('location', 'location must be an object { building, floor, room, instructions }');
    return undefined;
  }
  const sub = new Validator();
  const kind = sub.oneOf(raw, 'kind', ALL_LOCATION_KINDS);
  let name = sub.string(raw, 'name', { max: 60 });
  const building = sub.string(raw, 'building', { max: 60 });
  const floor = sub.string(raw, 'floor', { max: 20 });
  const room = sub.string(raw, 'room', { max: 40 });
  const notes = sub.string(raw, 'notes', { max: 200 });
  const instructions = sub.string(raw, 'instructions', { max: 200 });
  if (!name && !room) {
    sub.add('name', 'location needs a name or a room number');
  }
  sub.errors.forEach((e) => v.add(`location.${e.field}`, e.message));
  if (sub.errors.length > 0) return undefined;
  if (!name) name = room;
  const text = instructions || notes || '';
  return {
    kind: kind || 'room',
    name,
    building: building || '',
    floor: floor || '',
    room: room || '',
    notes: text,
    instructions: text,
  };
}

// POST /api/orders  (student | teacher)
// Body: { items: [{ foodId, quantity }], location: { kind, name, notes? }, notes? }
// Anything price-like in the body is ignored: the total is computed server-side.
const createOrder = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const idempotencyKey = v.string(
    { idempotencyKey: req.get('Idempotency-Key') },
    'idempotencyKey',
    {
      required: true,
      min: 8,
      max: 128,
      pattern: /^[A-Za-z0-9._:-]+$/,
      patternMessage: 'Idempotency-Key may contain only letters, numbers, ".", "_", ":" or "-"',
    }
  );
  const items = parseItems(v, body);
  const location = parseLocation(v, body);
  const notes = v.string(body, 'notes', { max: 300 });
  const paymentMethod = v.oneOf(body, 'paymentMethod', ['COUNTER', 'UPI']) || 'COUNTER';
  v.done();

  const created = await orders.createOrder({
    collegeId: req.tenant.collegeId,
    customer: req.user,
    items,
    location,
    notes,
    paymentMethod,
    idempotencyKey,
  });
  const order = await orders.loadPopulated(req.tenant.collegeId, created._id, {
    includePickupCode: true,
    includeDeliveryContact: true,
  });
  res.status(201).json({ success: true, order });
});

// GET /api/orders/my?status=&page=&limit=   (student | teacher)
const listMyOrders = asyncHandler(async (req, res) => {
  const v = new Validator();
  const status = v.oneOf(req.query, 'status', ALL_ORDER_STATUSES);
  v.done();
  const { page, limit, skip } = parsePagination(req.query);

  const filter = { customer: req.user._id };
  if (status) filter.status = status;

  const [list, total] = await Promise.all([
    orders.populateOrder(
      Order.scopedFind(req.tenant.collegeId, filter, null, { sort: { createdAt: -1, _id: -1 }, skip, limit }),
      { includeDeliveryContact: CUSTOMER_ROLES.includes(req.user.role) }
    ),
    Order.scopedCount(req.tenant.collegeId, filter),
  ]);
  res.json({ success: true, orders: list, pagination: paginationMeta(total, page, limit) });
});

// GET /api/orders/:id  (customer: own only | canteen/admin: any in college | delivery: assigned only)
// Anything the caller may not see answers 404, never 403.
const getOrder = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const accessible = await orders.getAccessibleOrder(req.tenant.collegeId, req.params.id, req.user);
  const order = await orders.loadPopulated(req.tenant.collegeId, accessible._id, {
    includePickupCode: CUSTOMER_ROLES.includes(req.user.role),
    includeDeliveryContact: CUSTOMER_ROLES.includes(req.user.role),
  });
  res.json({ success: true, order });
});

// GET /api/orders/:id/history  (same visibility as getOrder)
const getOrderHistory = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const history = await orders.getOrderHistory(req.tenant.collegeId, req.params.id, req.user);
  res.json({ success: true, history });
});

// POST /api/orders/:id/cancel  body: { reason? }
// Customer: own order, only while PLACED. canteen/admin: PLACED..READY.
const cancelOrder = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const reason = v.string(body, 'reason', { max: 300 });
  v.done();

  const updated = await orders.transitionOrder({
    collegeId: req.tenant.collegeId,
    orderId: req.params.id,
    to: ORDER_STATUS.CANCELLED,
    actor: req.user,
    reason,
  });
  const order = await orders.loadPopulated(req.tenant.collegeId, updated._id, {
    includePickupCode: CUSTOMER_ROLES.includes(req.user.role),
    includeDeliveryContact: CUSTOMER_ROLES.includes(req.user.role),
  });
  res.json({ success: true, order });
});

const rateOrder = asyncHandler(async (req, res) => {
  requireObjectIdParam(req.params.id);
  const body = bodyOf(req);
  const v = new Validator();
  const stars = v.int(body, 'stars', { required: true, min: 1, max: 5 });
  const comment = v.string(body, 'comment', { min: 0, max: 500 });
  v.done();
  const updated = await orders.rateOrder({
    collegeId: req.tenant.collegeId,
    orderId: req.params.id,
    actor: req.user,
    stars,
    comment: comment || '',
  });
  const order = await orders.loadPopulated(req.tenant.collegeId, updated._id, {
    includePickupCode: true,
    includeDeliveryContact: true,
  });
  res.json({ success: true, order });
});

// POST /api/orders/:orderId/assign   body: { deliveryPersonId }   (canteen | admin)
// Agreed contract. `deliveryUserId` is still accepted as a legacy alias.
// Only READY orders can be assigned; success moves the order READY -> ASSIGNED.
const assignDelivery = asyncHandler(async (req, res) => {
  const orderId = req.params.orderId || req.params.id;
  requireObjectIdParam(orderId);
  const body = bodyOf(req);
  const v = new Validator();
  const field = body.deliveryPersonId === undefined && body.deliveryUserId !== undefined ? 'deliveryUserId' : 'deliveryPersonId';
  const deliveryUserId = v.objectId(body, field, { required: true });
  v.done();

  const updated = await orders.assignDelivery({
    collegeId: req.tenant.collegeId,
    orderId,
    deliveryUserId,
    actor: req.user,
  });
  const order = await orders.loadPopulated(req.tenant.collegeId, updated._id);
  res.json({ success: true, order });
});

module.exports = { createOrder, listMyOrders, getOrder, getOrderHistory, cancelOrder, rateOrder, assignDelivery };

