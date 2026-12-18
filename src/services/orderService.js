const ApiError = require('../utils/ApiError');
const crypto = require('crypto');
const mongoose = require('mongoose');
const env = require('../config/env');
const Food = require('../models/Food');
const Order = require('../models/Order');
const Counter = require('../models/Counter');
const User = require('../models/User');
const College = require('../models/College');
const OrderStatusHistory = require('../models/OrderStatusHistory');
const notifications = require('./notificationService');
const { supportsTransactions, withTransaction } = require('../utils/mongoTransactions');
const { assertTransitionAllowed } = require('../utils/statusMachine');
const { TENANT_ROLES } = require('../config/roles');
const {
  ORDER_STATUS,
  ASSIGNABLE_STATUSES,
  STAFF_ROLES,
  CUSTOMER_ROLES,
  CUSTOMER_CANCELLABLE_STATUSES,
  STATUS_TIMESTAMP_FIELD,
  REASON_REQUIRED_STATUSES,
  ORDER_LIMITS,
  ACTIVE_STATUSES,
  TERMINAL_STATUSES,
  DELIVERY_ACTIVE_STATUSES,
} = require('../config/constants');

function logError(...args) {
  if (env.nodeEnv !== 'test') {
    // eslint-disable-next-line no-console
    console.error(...args);
  }
}

const sameId = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && String(a) === String(b);

function requireTransactionsInProduction() {
  if (env.nodeEnv === 'production' && !supportsTransactions()) {
    throw ApiError.unavailable('Order writes require MongoDB transaction support');
  }
}

function hashOrderRequest({ merged, location, notes, paymentMethod }) {
  const items = [...merged.entries()]
    .map(([foodId, quantity]) => [String(foodId).toLowerCase(), quantity])
    .sort(([a], [b]) => a.localeCompare(b));
  const request = { items, location, notes: notes || '' };
  if (paymentMethod !== 'COUNTER') request.paymentMethod = paymentMethod;
  return crypto.createHash('sha256')
    .update(JSON.stringify(request))
    .digest('hex');
}

async function findIdempotentOrder({ idempotencyKey, customer, collegeId, requestHash, session }) {
  let query = Order.findOne({ idempotencyKey }).select('+idempotencyRequestHash customer college');
  if (session) query = query.session(session);
  const existing = await query;
  if (!existing) return null;
  if (!sameId(existing.customer, customer._id) || !sameId(existing.college, collegeId)) {
    throw ApiError.conflict('Idempotency key has already been used');
  }
  if (existing.idempotencyRequestHash !== requestHash) {
    throw ApiError.conflict('Idempotency key cannot be reused for a different order');
  }
  return existing;
}

/**
 * Can `actor` even SEE this order? Used so that a restricted resource answers
 * 404 (not 403) - the caller cannot tell "not yours" from "doesn't exist".
 *   staff    -> any order in their own college
 *   customer -> only orders they placed
 *   delivery -> only orders assigned to them
 */
function actorCanAccessOrder(order, actor) {
  if (STAFF_ROLES.includes(actor.role)) return true;
  if (CUSTOMER_ROLES.includes(actor.role)) return sameId(order.customer, actor._id);
  if (actor.role === TENANT_ROLES.DELIVERY) return sameId(order.assignedDelivery, actor._id);
  return false;
}

/** Loads an order the actor may see, or throws 404. */
async function getAccessibleOrder(collegeId, orderId, actor) {
  const order = await Order.scopedFindById(collegeId, orderId);
  if (!order || !actorCanAccessOrder(order, actor)) {
    throw ApiError.notFound('Order not found');
  }
  return order;
}

// ------------------------------------------------------------ order number
async function nextOrderNumber(collegeId, session) {
  let lastErr;
  // Two simultaneous FIRST orders of a college can race on the upsert and one
  // gets a duplicate-key error; the retry then just increments.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const counter = await Counter.scopedFindOneAndUpdate(
        collegeId,
        { key: 'order' },
        { $inc: { seq: 1 } },
        { upsert: true, new: true, runValidators: false, setDefaultsOnInsert: false, session }
      );
      return { seq: counter.seq, orderNumber: `ORD-${String(counter.seq).padStart(6, '0')}` };
    } catch (err) {
      lastErr = err;
      if (session) throw err;
      if (err && err.code !== 11000) throw err;
    }
  }
  throw lastErr;
}

// ------------------------------------------------------------------ create
/**
 * items: [{ foodId, quantity }] already shape-validated by the controller.
 * Prices come ONLY from the database - nothing price-like from the client is
 * ever read.
 */
async function createOrder({ collegeId, customer, items, location, notes, idempotencyKey, paymentMethod = 'COUNTER' }) {
  // Merge duplicate foodIds so "2 x pizza" + "1 x pizza" == "3 x pizza".
  const merged = new Map();
  for (const item of items) {
    merged.set(item.foodId, (merged.get(item.foodId) || 0) + item.quantity);
  }
  for (const [, qty] of merged) {
    if (qty > ORDER_LIMITS.MAX_QUANTITY_PER_ITEM) {
      throw ApiError.badRequest(
        `Quantity per item cannot exceed ${ORDER_LIMITS.MAX_QUANTITY_PER_ITEM}`
      );
    }
  }

  const requestHash = hashOrderRequest({ merged, location, notes, paymentMethod });
  const lookup = () => findIdempotentOrder({ idempotencyKey, customer, collegeId, requestHash });
  const existing = await lookup();
  if (existing) return existing;

  const college = await College.findById(collegeId).select('canteenIsOpen');
  if (!college) throw ApiError.notFound('College not found');
  if (college.canteenIsOpen === false) throw ApiError.conflict('The canteen is currently closed.');

  const ids = [...merged.keys()];
  const foods = await Food.scopedFind(collegeId, { _id: { $in: ids } });
  const foodById = new Map(foods.map((f) => [String(f._id), f]));

  const missing = ids.filter((id) => !foodById.has(id));
  if (missing.length > 0) {
    throw ApiError.badRequest(
      'One or more food items do not exist',
      missing.map((id) => ({ field: 'items.foodId', message: `Food ${id} not found` }))
    );
  }

  const unavailable = ids.filter((id) => !foodById.get(id).isAvailable);
  if (unavailable.length > 0) {
    throw ApiError.conflict(
      `Not available right now: ${unavailable.map((id) => foodById.get(id).name).join(', ')}`
    );
  }

  let totalAmountPaise = 0;
  let itemCount = 0;
  const prepTimeMinutes = Math.max(...ids.map((id) => foodById.get(id).prepTimeMinutes || 10));
  const lineItems = ids.map((id) => {
    const food = foodById.get(id);
    const quantity = merged.get(id);
    const lineTotalPaise = food.pricePaise * quantity; // integer math, exact
    totalAmountPaise += lineTotalPaise;
    itemCount += quantity;
    return { food: food._id, name: food.name, unitPricePaise: food.pricePaise, quantity, lineTotalPaise };
  });

  if (totalAmountPaise > ORDER_LIMITS.MAX_ORDER_TOTAL_PAISE) {
    throw ApiError.badRequest('Order total exceeds the maximum allowed amount');
  }

  const createRecords = async (session) => {
    const alreadyCreated = await findIdempotentOrder({
      idempotencyKey,
      customer,
      collegeId,
      requestHash,
      session,
    });
    if (alreadyCreated) return alreadyCreated;

    const { orderNumber } = await nextOrderNumber(collegeId, session);
    const options = session ? { session } : {};
    const order = await Order.scopedCreate(collegeId, {
      orderNumber,
      customer: customer._id,
      idempotencyKey,
      idempotencyRequestHash: requestHash,
      items: lineItems,
      itemCount,
      totalAmountPaise,
      paymentMethod,
      pickupCode: String(crypto.randomInt(1000, 10000)),
      estimatedReadyAt: new Date(Date.now() + prepTimeMinutes * 60 * 1000),
      location,
      notes: notes || '',
      status: ORDER_STATUS.PLACED,
      statusUpdatedAt: new Date(),
    }, options);

    await OrderStatusHistory.scopedCreate(collegeId, {
      order: order._id,
      fromStatus: null,
      toStatus: ORDER_STATUS.PLACED,
      changedBy: customer._id,
      changedByRole: customer.role,
      reason: '',
    }, options);
    await College.updateOne(
      { _id: collegeId, registeredVia: 'self', activated: false },
      { $set: { activated: true, lastOrderAt: new Date() } },
      options
    );
    await College.updateOne(
      { _id: collegeId, registeredVia: 'self', activated: true },
      { $set: { lastOrderAt: new Date() } },
      options
    );
    return order;
  };

  if (supportsTransactions()) {
    try {
      return await withTransaction(createRecords);
    } catch (err) {
      if (err?.code === 11000) {
        const duplicate = await lookup();
        if (duplicate) return duplicate;
      }
      throw err;
    }
  }

  requireTransactionsInProduction();
  const { orderNumber } = await nextOrderNumber(collegeId);
  let order;
  try {
    order = await Order.scopedCreate(collegeId, {
      orderNumber,
      customer: customer._id,
      idempotencyKey,
      idempotencyRequestHash: requestHash,
      items: lineItems,
      itemCount,
      totalAmountPaise,
      paymentMethod,
      pickupCode: String(crypto.randomInt(1000, 10000)),
      estimatedReadyAt: new Date(Date.now() + prepTimeMinutes * 60 * 1000),
      location,
      notes: notes || '',
      status: ORDER_STATUS.PLACED,
      statusUpdatedAt: new Date(),
    });
  } catch (err) {
    if (err?.code === 11000) {
      const duplicate = await lookup();
      if (duplicate) return duplicate;
    }
    throw err;
  }

  try {
    await OrderStatusHistory.scopedCreate(collegeId, {
      order: order._id,
      fromStatus: null,
      toStatus: ORDER_STATUS.PLACED,
      changedBy: customer._id,
      changedByRole: customer.role,
      reason: '',
    });
    await College.updateOne(
      { _id: collegeId, registeredVia: 'self' },
      { $set: { activated: true, lastOrderAt: new Date() } }
    );
  } catch (err) {
    logError('[order] history write failed, removing order', err.message);
    try {
      const deleted = await Order.scopedDeleteById(collegeId, order._id);
      if (!deleted) throw new Error('created order could not be found for compensation');
    } catch (rollbackError) {
      logError('[order] failed to compensate order after history error', rollbackError.message);
    }
    throw err;
  }

  return order;
}

// -------------------------------------------------------------- transition
/**
 * THE single place an order's status changes. Every status endpoint (accept,
 * reject, preparing, ready, pickup, deliver, cancel) funnels through here, so
 * validation, concurrency safety, history and notifications cannot drift apart.
 *
 * Concurrency: the write is a compare-and-set on `status` - if two requests
 * race (e.g. two canteen staff both press "accept", or customer cancels at
 * the instant canteen accepts) exactly one wins and the other gets 409.
 */
async function transitionOrder({ collegeId, orderId, to, actor, reason }) {
  const order = await getAccessibleOrder(collegeId, orderId, actor);
  const from = order.status;

  assertTransitionAllowed({ from, to, role: actor.role });

  // Customers may only cancel BEFORE the canteen accepts.
  if (
    to === ORDER_STATUS.CANCELLED &&
    CUSTOMER_ROLES.includes(actor.role) &&
    !CUSTOMER_CANCELLABLE_STATUSES.includes(from)
  ) {
    throw ApiError.conflict(
      `Order can no longer be cancelled by the customer (current status: ${from})`
    );
  }

  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (REASON_REQUIRED_STATUSES.includes(to) && !cleanReason) {
    throw ApiError.badRequest('A reason is required for this action', [
      { field: 'reason', message: 'reason is required' },
    ]);
  }

  const now = new Date();
  const set = { status: to, statusUpdatedAt: now, [STATUS_TIMESTAMP_FIELD[to]]: now };
  if (to === ORDER_STATUS.REJECTED) set.rejectionReason = cleanReason;
  if (to === ORDER_STATUS.CANCELLED) {
    set.cancellationReason = cleanReason;
    set.cancelledBy = actor._id;
  }

  let updated;
  const writeWithHistory = async (session) => {
    updated = await Order.scopedFindOneAndUpdate(
      collegeId,
      { _id: order._id, status: from },
      { $set: set },
      session ? { session } : {}
    );
    if (!updated) {
      throw ApiError.conflict('Order was modified by another request; reload it and try again');
    }

    await OrderStatusHistory.scopedCreate(collegeId, {
      order: updated._id,
      fromStatus: from,
      toStatus: to,
      changedBy: actor._id,
      changedByRole: actor.role,
      reason: cleanReason,
    }, session ? { session } : {});
    return updated;
  };

  if (supportsTransactions()) {
    updated = await withTransaction(writeWithHistory);
  } else {
    requireTransactionsInProduction();
    try {
      updated = await writeWithHistory(null);
    } catch (err) {
      if (updated) {
        const rollback = {
          status: from,
          statusUpdatedAt: order.statusUpdatedAt,
          [STATUS_TIMESTAMP_FIELD[to]]: order[STATUS_TIMESTAMP_FIELD[to]] || null,
        };
        if (to === ORDER_STATUS.REJECTED) rollback.rejectionReason = order.rejectionReason;
        if (to === ORDER_STATUS.CANCELLED) {
          rollback.cancellationReason = order.cancellationReason;
          rollback.cancelledBy = order.cancelledBy;
        }
        try {
          const reverted = await Order.scopedFindOneAndUpdate(
            collegeId,
            { _id: updated._id, status: to },
            { $set: rollback }
          );
          if (!reverted) throw new Error('order changed before compensation');
        } catch (rollbackError) {
          logError('[order] failed to compensate status after history error', rollbackError.message);
        }
      }
      throw err;
    }
  }

  await notifications.notifyStatusChange(collegeId, updated, to, { reason: cleanReason, actorId: actor._id });

  // READY -> hand the order to a free delivery person straight away. A delivered/cancelled
  // assignment frees its delivery person, so waiting READY orders get another chance.
  try {
    if (to === ORDER_STATUS.READY) {
      const assigned = await autoAssignOrder(collegeId, updated._id, actor);
      if (assigned) return assigned;
    } else if (updated.assignedDelivery && (to === ORDER_STATUS.DELIVERED || to === ORDER_STATUS.CANCELLED)) {
      await assignPendingOrders(collegeId);
    }
  } catch (err) {
    logError('[order] auto-assign failed', err.message);
  }
  return updated;
}

async function rateOrder({ collegeId, orderId, actor, stars, comment = '' }) {
  if (!CUSTOMER_ROLES.includes(actor.role)) throw ApiError.forbidden('Only customers can rate orders');
  const order = await getAccessibleOrder(collegeId, orderId, actor);
  if (order.status !== ORDER_STATUS.DELIVERED) {
    throw ApiError.conflict('You can rate an order after it is delivered');
  }
  const updated = await Order.scopedFindOneAndUpdate(
    collegeId,
    { _id: order._id, customer: actor._id, status: ORDER_STATUS.DELIVERED, rating: null },
    {
      $set: {
        rating: {
          stars,
          comment: comment.trim(),
          ratedAt: new Date(),
          ratedBy: actor._id,
        },
      },
    },
    { new: true, runValidators: true }
  );
  if (!updated) throw ApiError.conflict('This order has already been rated');
  return updated;
}

// ------------------------------------------------------- delivery assignment
/**
 * The ONE atomic READY -> ASSIGNED write, shared by manual and automatic assignment.
 * The compare-and-set on `assignedDelivery: null` + `status: READY` guarantees an order
 * never gets two delivery people and two callers never both win.
 * `assignedBy` is null for automatic assignments.
 */
async function commitAssignment({ collegeId, order, deliveryUser, assignedBy, changedBy, changedByRole, reason }) {
  const now = new Date();
  let updated;
  const writeWithHistory = async (session) => {
    updated = await Order.scopedFindOneAndUpdate(
      collegeId,
      { _id: order._id, assignedDelivery: null, status: ORDER_STATUS.READY },
      {
        $set: {
          status: ORDER_STATUS.ASSIGNED,
          statusUpdatedAt: now,
          assignedDelivery: deliveryUser._id,
          assignedAt: now,
          assignedBy,
        },
      },
      session ? { session } : {}
    );
    if (!updated) {
      throw ApiError.conflict('Order was assigned or changed by another request; reload it and try again');
    }

    await OrderStatusHistory.scopedCreate(collegeId, {
      order: updated._id,
      fromStatus: ORDER_STATUS.READY,
      toStatus: ORDER_STATUS.ASSIGNED,
      changedBy,
      changedByRole,
      reason,
    }, session ? { session } : {});
    return updated;
  };

  if (supportsTransactions()) {
    updated = await withTransaction(writeWithHistory);
  } else {
    requireTransactionsInProduction();
    try {
      updated = await writeWithHistory(null);
    } catch (err) {
      if (updated) {
        try {
          const reverted = await Order.scopedFindOneAndUpdate(
            collegeId,
            { _id: updated._id, status: ORDER_STATUS.ASSIGNED },
            {
              $set: {
                status: ORDER_STATUS.READY,
                statusUpdatedAt: order.statusUpdatedAt,
                assignedDelivery: null,
                assignedAt: null,
                assignedBy: null,
              },
            }
          );
          if (!reverted) throw new Error('order changed before compensation');
        } catch (rollbackError) {
          logError('[order] failed to compensate assignment after history error', rollbackError.message);
        }
      }
      throw err;
    }
  }

  return updated;
}

/**
 * POST /api/orders/:orderId/assign  -> READY -> ASSIGNED.
 * Rules: staff only (route), order must be READY and unassigned, delivery
 * person must be an ACTIVE delivery-role user of the SAME college (the tenant
 * scoped lookup guarantees the college match).
 */
async function assignDelivery({ collegeId, orderId, deliveryUserId, actor }) {
  const order = await Order.scopedFindById(collegeId, orderId);
  if (!order) throw ApiError.notFound('Order not found');

  const deliveryUser = await User.scopedFindOne(collegeId, {
    _id: deliveryUserId,
    role: TENANT_ROLES.DELIVERY,
    isActive: true,
  });
  if (!deliveryUser) throw ApiError.notFound('Delivery person not found');

  if (order.assignedDelivery) {
    throw ApiError.conflict('This order already has a delivery person assigned');
  }
  if (!ASSIGNABLE_STATUSES.includes(order.status)) {
    throw ApiError.conflict(
      `A delivery person can only be assigned when the order is READY (current status: ${order.status})`
    );
  }
  assertTransitionAllowed({ from: order.status, to: ORDER_STATUS.ASSIGNED, role: actor.role });

  const updated = await commitAssignment({
    collegeId,
    order,
    deliveryUser,
    assignedBy: actor._id,
    changedBy: actor._id,
    changedByRole: actor.role,
    reason: '',
  });

  await notifications.notifyDeliveryAssigned(collegeId, updated);
  return updated;
}

/**
 * Orders the delivery people best-suited first: fewest active (ASSIGNED / PICKED_UP) orders,
 * ties broken by who has been idle the longest (last assignment/pickup/delivery, or account
 * creation if they never had one). Pure - `stats` rows are { _id, active, lastActivityAt }.
 */
function rankDeliveryPartners(partners, stats) {
  const byId = new Map(stats.map((row) => [String(row._id), row]));
  return partners
    .map((partner) => {
      const row = byId.get(String(partner._id));
      return { partner, active: row?.active || 0, idleSince: new Date(row?.lastActivityAt || partner.createdAt).getTime() };
    })
    .sort((a, b) => a.active - b.active || a.idleSince - b.idleSince || String(a.partner._id).localeCompare(String(b.partner._id)))
    .map((entry) => entry.partner);
}

/** The best available delivery person of the college (active + approved), or null if there is none. */
async function pickDeliveryPartner(collegeId) {
  const partners = await User.scopedFind(collegeId, {
    role: TENANT_ROLES.DELIVERY,
    isActive: true,
    approvalStatus: { $nin: ['pending', 'rejected'] },
  }).select('createdAt');
  if (partners.length === 0) return null;
  const stats = await Order.aggregate([
    { $match: { college: new mongoose.Types.ObjectId(String(collegeId)), assignedDelivery: { $in: partners.map((p) => p._id) } } },
    {
      $group: {
        _id: '$assignedDelivery',
        active: { $sum: { $cond: [{ $in: ['$status', [...DELIVERY_ACTIVE_STATUSES]] }, 1, 0] } },
        lastActivityAt: { $max: { $max: ['$assignedAt', '$pickedUpAt', '$deliveredAt'] } },
      },
    },
  ]);
  return rankDeliveryPartners(partners, stats)[0];
}

/**
 * Automatically assigns ONE unassigned READY order to the best available delivery person.
 * Returns the updated order, or null if nothing was assigned (feature off, order no longer
 * READY/unassigned, nobody available, or another request won the race). `actor` is whoever
 * made the order READY; when omitted (background sweep) that person is read from the history.
 */
async function autoAssignOrder(collegeId, orderId, actor) {
  if (!env.autoAssignDelivery) return null;
  const order = await Order.scopedFindOne(collegeId, { _id: orderId, status: ORDER_STATUS.READY, assignedDelivery: null });
  if (!order) return null;
  const deliveryUser = await pickDeliveryPartner(collegeId);
  if (!deliveryUser) return null;

  let by = actor && { id: actor._id, role: actor.role };
  if (!by) {
    const ready = await OrderStatusHistory.scopedFindOne(collegeId, { order: order._id, toStatus: ORDER_STATUS.READY });
    if (!ready) return null;
    by = { id: ready.changedBy, role: ready.changedByRole };
  }

  let updated;
  try {
    updated = await commitAssignment({
      collegeId,
      order,
      deliveryUser,
      assignedBy: null, // null = assigned automatically
      changedBy: by.id,
      changedByRole: by.role,
      reason: 'Auto-assigned',
    });
  } catch (err) {
    if (err.statusCode === 409) return null; // someone else assigned / changed it first
    throw err;
  }
  await notifications.notifyDeliveryAssigned(collegeId, updated);
  return updated;
}

/**
 * Retries assignment for every unassigned READY order (oldest first) of one college, or of all
 * colleges when `collegeId` is omitted (background sweep). Returns how many orders were assigned.
 */
async function assignPendingOrders(collegeId) {
  if (!env.autoAssignDelivery) return 0;
  const filter = { status: ORDER_STATUS.READY, assignedDelivery: null };
  if (collegeId) filter.college = collegeId;
  // System job: it deliberately spans tenants, but every assignment below is college-scoped.
  const waiting = await Order.find(filter).sort({ readyAt: 1, _id: 1 }).limit(200).select('college');
  const noPartner = new Set();
  let assigned = 0;
  for (const { _id, college } of waiting) {
    if (noPartner.has(String(college))) continue;
    const updated = await autoAssignOrder(college, _id); // eslint-disable-line no-await-in-loop
    if (updated) assigned += 1;
    else if (!(await pickDeliveryPartner(college))) noPartner.add(String(college)); // eslint-disable-line no-await-in-loop
  }
  return assigned;
}

/** Starts the periodic check for unassigned READY orders. Returns the timer (call clearInterval to stop). */
function startAutoAssignLoop(intervalMs = env.autoAssignIntervalMs) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await assignPendingOrders();
    } catch (err) {
      logError('[order] auto-assign sweep failed', err.message);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
  return timer;
}

async function verifyPickupCodeAndDeliver({ collegeId, orderId, code, actor }) {
  const order = await getAccessibleOrder(collegeId, orderId, actor);
  if (order.status !== ORDER_STATUS.PICKED_UP) {
    throw ApiError.conflict('This order must be picked up before delivery can be confirmed');
  }

  const secureOrder = await Order.scopedFindById(collegeId, orderId).select('+pickupCode +pickupCodeWrongAttempts');
  if (!secureOrder) throw ApiError.notFound('Order not found');

  if (!secureOrder.pickupCode) {
    secureOrder.pickupCode = String(crypto.randomInt(1000, 10000));
  }
  const attempts = secureOrder.pickupCodeWrongAttempts || 0;
  if (attempts >= 5) {
    throw ApiError.tooManyRequests('Too many wrong pickup code attempts. Contact the canteen.');
  }
  if (!/^\d{4}$/.test(code || '') || code !== secureOrder.pickupCode) {
    const updatedAttempts = attempts + 1;
    secureOrder.pickupCodeWrongAttempts = updatedAttempts;
    await secureOrder.save();
    if (updatedAttempts >= 5) {
      throw ApiError.tooManyRequests('Too many wrong pickup code attempts. Contact the canteen.');
    }
    const err = ApiError.badRequest('Wrong pickup code');
    err.code = 'WRONG_PICKUP_CODE';
    err.details = [{ field: 'pickupCode', message: `Wrong pickup code. ${5 - updatedAttempts} attempt${5 - updatedAttempts === 1 ? '' : 's'} remaining.` }];
    throw err;
  }

  secureOrder.pickupCodeWrongAttempts = 0;
  await secureOrder.save();
  return transitionOrder({
    collegeId,
    orderId,
    to: ORDER_STATUS.DELIVERED,
    actor,
  });
}

// ----------------------------------------------------------------- helpers
async function getOrderHistory(collegeId, orderId, actor) {
  const order = await getAccessibleOrder(collegeId, orderId, actor);
  return OrderStatusHistory.scopedFind(collegeId, { order: order._id }, null, { sort: { createdAt: 1, _id: 1 } });
}

async function populateOrder(query, { includeDeliveryContact = false, includePickupCode = false } = {}) {
  const populated = await query
    .populate('customer', 'name role')
    .populate('assignedDelivery', includeDeliveryContact ? 'name phone' : 'name')
    .populate('assignedBy', 'name');

  const orders = Array.isArray(populated) ? populated : [populated];
  for (const order of orders) {
    if (order?.assignedDelivery && includeDeliveryContact && !ACTIVE_STATUSES.includes(order.status)) {
      order.assignedDelivery.phone = undefined;
    }
    if (order && includePickupCode && TERMINAL_STATUSES.includes(order.status)) {
      order.pickupCode = undefined;
    }
  }
  return populated;
}

// Convenience used by controllers: re-fetch with display fields populated.
async function loadPopulated(collegeId, orderId, { includePickupCode = false, includeDeliveryContact = false } = {}) {
  let query = Order.scopedFindOne(collegeId, { _id: orderId });
  if (includePickupCode) query = query.select('+pickupCode');
  const populated = await populateOrder(query, { includeDeliveryContact, includePickupCode });
  if (populated && includePickupCode && !populated.pickupCode && !TERMINAL_STATUSES.includes(populated.status)) {
    populated.pickupCode = String(crypto.randomInt(1000, 10000));
    await Order.scopedFindOneAndUpdate(
      collegeId,
      { _id: populated._id },
      { $set: { pickupCode: populated.pickupCode } },
      { runValidators: true }
    );
  }
  return populated;
}

module.exports = {
  createOrder,
  transitionOrder,
  assignDelivery,
  autoAssignOrder,
  assignPendingOrders,
  startAutoAssignLoop,
  rankDeliveryPartners,
  getAccessibleOrder,
  getOrderHistory,
  rateOrder,
  actorCanAccessOrder,
  verifyPickupCodeAndDeliver,
  populateOrder,
  loadPopulated,
};

