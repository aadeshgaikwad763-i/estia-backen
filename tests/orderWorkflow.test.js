const dbSetup = require('./setup');
const {
  app, request, authHeader, setupCollege, addUser, createCategoryDirect, createFoodDirect, orderBody, unique,
} = require('./helpers');
const Order = require('../src/models/Order');
const OrderStatusHistory = require('../src/models/OrderStatusHistory');
const College = require('../src/models/College');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (u) => authHeader(u.token);

async function seed() {
  const ctx = await setupCollege();
  const cat = await createCategoryDirect(ctx.college);
  const food = await createFoodDirect(ctx.college, cat, { name: 'Sandwich', price: 50 });
  return { ...ctx, cat, food };
}

async function placeOrder(ctx, student = ctx.users.student) {
  const res = await request(app).post('/api/orders').set(A(student)).set('Idempotency-Key', unique('idem'))
    .send(orderBody([{ foodId: String(ctx.food._id), quantity: 1 }]));
  expect(res.status).toBe(201);
  return res.body.order._id;
}

const canteen = (ctx, id, action, body = {}, user = ctx.users.canteen) =>
  request(app).post(`/api/canteen/orders/${id}/${action}`).set(A(user)).send(body);
async function delivery(id, action, user, body = {}) {
  let payload = body;
  if (action === 'deliver' && payload.pickupCode === undefined) {
    const order = await Order.findById(id).select('+pickupCode');
    payload = { pickupCode: order?.pickupCode };
  }
  return request(app).post(`/api/delivery/orders/${id}/${action}`).set(A(user)).send(payload);
}
const assign = (ctx, id, deliveryUser, user = ctx.users.canteen) =>
  request(app).post(`/api/orders/${id}/assign`).set(A(user)).send({ deliveryPersonId: String(deliveryUser.user._id) });
const statusOf = async (id) => (await Order.findById(id)).status;

describe('Full order lifecycle + status history', () => {
  test('delivery can deliver only with the correct pickup code and wrong attempts are limited', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await delivery(id, 'pickup', ctx.users.delivery);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const wrong = await delivery(id, 'deliver', ctx.users.delivery, { pickupCode: '0000' });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('WRONG_PICKUP_CODE');
    }
    const fifth = await delivery(id, 'deliver', ctx.users.delivery, { pickupCode: '0000' });
    expect(fifth.status).toBe(429);

    const student = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(student.body.order.pickupCode).toMatch(/^\d{4}$/);
    expect((await delivery(id, 'deliver', ctx.users.delivery, { pickupCode: student.body.order.pickupCode })).status).toBe(429);
  });

  test('correct pickup code marks the order delivered and hides the code afterward', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await delivery(id, 'pickup', ctx.users.delivery);

    const student = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    const code = student.body.order.pickupCode;
    const delivered = await delivery(id, 'deliver', ctx.users.delivery, { pickupCode: code });
    expect(delivered.status).toBe(200);
    expect(delivered.body.order.status).toBe('DELIVERED');

    const deliveryRead = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.delivery));
    expect(deliveryRead.status).toBe(200);
    const studentAfter = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(studentAfter.body.order.pickupCode).toBeUndefined();
  });

  test('student sees only the active delivery partner name and phone', async () => {
    const ctx = await seed();
    ctx.users.delivery.user.phone = '9876543210';
    await ctx.users.delivery.user.save();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);

    const student = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(student.status).toBe(200);
    expect(student.body.order.assignedDelivery).toMatchObject({
      name: ctx.users.delivery.user.name,
      phone: '9876543210',
    });
    expect(student.body.order.assignedDelivery.email).toBeUndefined();
    expect(student.body.order.assignedDelivery.role).toBeUndefined();

    const staff = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.delivery));
    expect(staff.body.order.assignedDelivery.phone).toBeUndefined();

    await delivery(id, 'pickup', ctx.users.delivery);
    await delivery(id, 'deliver', ctx.users.delivery);
    const delivered = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(delivered.body.order.assignedDelivery.phone).toBeUndefined();
  });

  test('order response includes payment, pickup code and ETA; only the customer sees the pickup code', async () => {
    const ctx = await seed();
    const response = await request(app).post('/api/orders')
      .set(A(ctx.users.student))
      .set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(ctx.food._id), quantity: 1 }], { paymentMethod: 'UPI' }));

    expect(response.status).toBe(201);
    expect(response.body.order.paymentMethod).toBe('UPI');
    expect(response.body.order.pickupCode).toMatch(/^\d{4}$/);
    expect(response.body.order.estimatedReadyAt).toBeTruthy();
    const studentOrder = await request(app).get(`/api/orders/${response.body.order._id}`).set(A(ctx.users.student));
    expect(studentOrder.status).toBe(200);
    expect(studentOrder.body.order.pickupCode).toBe(response.body.order.pickupCode);
    const staffOrder = await request(app).get(`/api/orders/${response.body.order._id}`).set(A(ctx.users.canteen));
    expect(staffOrder.body.order.pickupCode).toBeUndefined();
  });

  test('closed canteen rejects new orders but allows idempotent retries of an existing order', async () => {
    const ctx = await seed();
    const key = unique('idem');
    const payload = orderBody([{ foodId: String(ctx.food._id), quantity: 1 }]);
    const first = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', key).send(payload);
    expect(first.status).toBe(201);
    await College.findByIdAndUpdate(ctx.college._id, { canteenIsOpen: false });

    const retry = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', key).send(payload);
    expect(retry.status).toBe(201);
    expect(retry.body.order._id).toBe(first.body.order._id);
    const closed = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send(payload);
    expect(closed.status).toBe(409);
    expect(closed.body.message).toMatch(/currently closed/i);
  });

  test('customer can rate a delivered order once; staff and early ratings are rejected', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    expect((await request(app).post(`/api/orders/${id}/rating`).set(A(ctx.users.student)).send({ stars: 5 })).status).toBe(409);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await delivery(id, 'pickup', ctx.users.delivery);
    await delivery(id, 'deliver', ctx.users.delivery);

    const rated = await request(app).post(`/api/orders/${id}/rating`)
      .set(A(ctx.users.student)).send({ stars: 4, comment: 'Great lunch' });
    expect(rated.status).toBe(200);
    expect(rated.body.order.rating.stars).toBe(4);
    expect(rated.body.order.rating.comment).toBe('Great lunch');
    const ratings = await request(app).get('/api/canteen/reports/ratings').set(A(ctx.users.admin));
    expect(ratings.status).toBe(200);
    expect(ratings.body.ratings).toEqual([
      expect.objectContaining({ name: 'Sandwich', averageRating: 4, ratingCount: 1 }),
    ]);
    expect((await request(app).post(`/api/orders/${id}/rating`).set(A(ctx.users.student)).send({ stars: 5 })).status).toBe(409);
    expect((await request(app).post(`/api/orders/${id}/rating`).set(A(ctx.users.admin)).send({ stars: 5 })).status).toBe(403);
  });

  test('PLACED -> ACCEPTED -> PREPARING -> READY -> ASSIGNED -> PICKED_UP -> DELIVERED, with a history row per change', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);

    expect((await canteen(ctx, id, 'accept')).body.order.status).toBe('ACCEPTED');
    expect((await canteen(ctx, id, 'preparing')).body.order.status).toBe('PREPARING');
    const ready = await canteen(ctx, id, 'ready');
    expect(ready.body.order.status).toBe('READY');
    expect(ready.body.order.readyAt).toBeTruthy();
    const assigned = await assign(ctx, id, ctx.users.delivery);
    expect(assigned.status).toBe(200);
    expect(assigned.body.order.status).toBe('ASSIGNED');
    expect(assigned.body.order.assignedAt).toBeTruthy();
    const picked = await delivery(id, 'pickup', ctx.users.delivery);
    expect(picked.body.order.status).toBe('PICKED_UP');
    expect(picked.body.order.pickedUpAt).toBeTruthy();
    const done = await delivery(id, 'deliver', ctx.users.delivery);
    expect(done.body.order.status).toBe('DELIVERED');
    expect(done.body.order.deliveredAt).toBeTruthy();

    const hist = await request(app).get(`/api/orders/${id}/history`).set(A(ctx.users.student));
    expect(hist.status).toBe(200);
    const rows = hist.body.history;
    expect(rows.map((r) => r.newStatus)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'ASSIGNED', 'PICKED_UP', 'DELIVERED']);
    expect(rows.map((r) => r.previousStatus)).toEqual([null, 'PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'ASSIGNED', 'PICKED_UP']);
    expect(String(rows[0].updatedBy)).toBe(String(ctx.users.student.user._id));
    expect(String(rows[1].updatedBy)).toBe(String(ctx.users.canteen.user._id));
    expect(rows[1].updatedByRole).toBe('canteen');
    expect(String(rows[5].updatedBy)).toBe(String(ctx.users.delivery.user._id));
    expect(rows.every((r) => r.timestamp)).toBe(true);
  });

  test('rejection requires a reason; reason is stored on the order and in history', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);

    expect((await canteen(ctx, id, 'reject')).status).toBe(400);
    expect((await canteen(ctx, id, 'reject', { reason: '   ' })).status).toBe(400);
    expect(await statusOf(id)).toBe('PLACED');

    const res = await canteen(ctx, id, 'reject', { reason: 'Kitchen closed' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('REJECTED');
    expect(res.body.order.rejectionReason).toBe('Kitchen closed');

    const row = await OrderStatusHistory.findOne({ order: id, toStatus: 'REJECTED' });
    expect(row.reason).toBe('Kitchen closed');
    expect(row.fromStatus).toBe('PLACED');

    // terminal: nothing can follow
    expect((await canteen(ctx, id, 'accept')).status).toBe(409);
  });

  test('admin can drive canteen actions too', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    expect((await canteen(ctx, id, 'accept', {}, ctx.users.admin)).status).toBe(200);
  });
});

describe('Invalid and conflicting transitions -> 409', () => {
  test('cannot skip steps or repeat steps', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);

    expect((await canteen(ctx, id, 'preparing')).status).toBe(409);
    expect((await canteen(ctx, id, 'ready')).status).toBe(409);
    expect(await statusOf(id)).toBe('PLACED');

    expect((await canteen(ctx, id, 'accept')).status).toBe(200);
    expect((await canteen(ctx, id, 'accept')).status).toBe(409); // repeat
    expect((await canteen(ctx, id, 'reject', { reason: 'x' })).status).toBe(409); // accepted can't be rejected
    expect((await canteen(ctx, id, 'ready')).status).toBe(409); // skipped PREPARING
    expect((await canteen(ctx, id, 'preparing')).status).toBe(200);
    expect((await canteen(ctx, id, 'preparing')).status).toBe(409);
    expect((await canteen(ctx, id, 'accept')).status).toBe(409); // backwards
  });

  test('delivery cannot pick up before ASSIGNED, nor deliver before PICKED_UP', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');

    // not assigned to this delivery person yet -> the order is invisible (404)
    expect((await delivery(id, 'pickup', ctx.users.delivery)).status).toBe(404);
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    expect((await delivery(id, 'pickup', ctx.users.delivery)).status).toBe(404); // READY but unassigned
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(200);
    expect((await delivery(id, 'deliver', ctx.users.delivery)).status).toBe(409); // ASSIGNED, not picked up
    expect((await delivery(id, 'pickup', ctx.users.delivery)).status).toBe(200);
    expect((await delivery(id, 'pickup', ctx.users.delivery)).status).toBe(409); // repeat
    expect((await delivery(id, 'deliver', ctx.users.delivery)).status).toBe(200);
    expect((await delivery(id, 'deliver', ctx.users.delivery)).status).toBe(409);
  });

  test('a picked-up or delivered order cannot be cancelled', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await delivery(id, 'pickup', ctx.users.delivery);
    expect((await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.canteen)).send({})).status).toBe(409);
    await delivery(id, 'deliver', ctx.users.delivery);
    expect((await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.admin)).send({})).status).toBe(409);
  });

  test('invalid status never leaves a stray history row', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'ready'); // 409
    expect(await OrderStatusHistory.countDocuments({ order: id })).toBe(1); // only the creation row
  });
});

describe('Unauthorized status changes', () => {
  test('students/teachers/delivery cannot call canteen endpoints (403)', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    for (const role of ['student', 'teacher', 'delivery']) {
      for (const action of ['accept', 'reject', 'preparing', 'ready']) {
        expect((await canteen(ctx, id, action, { reason: 'x' }, ctx.users[role])).status).toBe(403);
      }
      expect((await assign(ctx, id, ctx.users.delivery, ctx.users[role])).status).toBe(403);
    }
    expect(await statusOf(id)).toBe('PLACED');
  });

  test('canteen/admin/student cannot call delivery endpoints (403)', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    for (const role of ['student', 'canteen', 'admin']) {
      expect((await delivery(id, 'pickup', ctx.users[role])).status).toBe(403);
      expect((await delivery(id, 'deliver', ctx.users[role])).status).toBe(403);
      expect((await request(app).get('/api/delivery/orders').set(A(ctx.users[role]))).status).toBe(403);
      expect((await request(app).get('/api/delivery/history').set(A(ctx.users[role]))).status).toBe(403);
    }
  });

  test('unauthenticated -> 401 everywhere', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    expect((await request(app).post(`/api/canteen/orders/${id}/accept`)).status).toBe(401);
    expect((await request(app).get('/api/canteen/dashboard')).status).toBe(401);
    expect((await request(app).get('/api/delivery/orders')).status).toBe(401);
    expect((await request(app).get('/api/notifications')).status).toBe(401);
  });

  test('students cannot view canteen order queues or the dashboard', async () => {
    const ctx = await seed();
    for (const path of ['/api/canteen/orders', '/api/canteen/dashboard', '/api/canteen/delivery-staff']) {
      expect((await request(app).get(path).set(A(ctx.users.student))).status).toBe(403);
      expect((await request(app).get(path).set(A(ctx.users.delivery))).status).toBe(403);
    }
  });

  test('malformed order id -> 400', async () => {
    const ctx = await seed();
    expect((await canteen(ctx, 'abc', 'accept')).status).toBe(400);
  });
});

describe('Concurrency safety', () => {
  test('two simultaneous accepts: exactly one wins, one history row', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    const results = await Promise.all([canteen(ctx, id, 'accept'), canteen(ctx, id, 'accept', {}, ctx.users.admin)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await OrderStatusHistory.countDocuments({ order: id, toStatus: 'ACCEPTED' })).toBe(1);
  });

  test('customer cancel vs canteen accept at the same instant: exactly one wins and state is consistent', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    const [cancel, accept] = await Promise.all([
      request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.student)).send({}),
      canteen(ctx, id, 'accept'),
    ]);
    expect([cancel.status, accept.status].sort()).toEqual([200, 409]);
    const final = await statusOf(id);
    expect(final).toBe(cancel.status === 200 ? 'CANCELLED' : 'ACCEPTED');
    expect(await OrderStatusHistory.countDocuments({ order: id })).toBe(2);
  });

  test('two simultaneous assignments of different delivery people: exactly one wins', async () => {
    const ctx = await seed();
    const d2 = await addUser(ctx.college, 'delivery');
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    const results = await Promise.all([assign(ctx, id, ctx.users.delivery), assign(ctx, id, d2)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200).body.order.assignedDelivery._id;
    expect(String((await Order.findById(id)).assignedDelivery)).toBe(String(winner));
  });
});

describe('Delivery assignment', () => {
  test('assign, view details, no duplicate assignment', async () => {
    const ctx = await seed();
    const d2 = await addUser(ctx.college, 'delivery');
    const id = await placeOrder(ctx);

    // not assignable until READY (PLACED, ACCEPTED, PREPARING all -> 409)
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(409);
    await canteen(ctx, id, 'accept');
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(409);
    await canteen(ctx, id, 'preparing');
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(409);
    await canteen(ctx, id, 'ready');

    const res = await assign(ctx, id, ctx.users.delivery);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('ASSIGNED');
    expect(res.body.order.assignedDelivery.name).toBeTruthy();
    expect(res.body.order.assignedAt).toBeTruthy();
    expect(res.body.order.assignedBy.name).toBeTruthy();

    // duplicates: same person again, or a different person
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(409);
    expect((await assign(ctx, id, d2)).status).toBe(409);
  });

  test('can only assign an ACTIVE delivery-role user of the same college', async () => {
    const ctx = await seed();
    const otherCollege = await setupCollege();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');

    expect((await assign(ctx, id, ctx.users.student)).status).toBe(404); // wrong role
    expect((await assign(ctx, id, ctx.users.canteen)).status).toBe(404);
    expect((await assign(ctx, id, otherCollege.users.delivery)).status).toBe(404); // other tenant

    const inactive = await addUser(ctx.college, 'delivery');
    inactive.user.isActive = false;
    await inactive.user.save();
    expect((await assign(ctx, id, inactive)).status).toBe(404);

    const bad = await request(app).post(`/api/orders/${id}/assign`).set(A(ctx.users.canteen)).send({ deliveryPersonId: 'nope' });
    expect(bad.status).toBe(400);
    const missing = await request(app).post(`/api/orders/${id}/assign`).set(A(ctx.users.canteen)).send({});
    expect(missing.status).toBe(400);

    expect((await Order.findById(id)).assignedDelivery).toBeNull();
  });

  test('cannot assign to rejected / cancelled orders', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'reject', { reason: 'no' });
    expect((await assign(ctx, id, ctx.users.delivery)).status).toBe(409);
  });

  test('delivery-staff list: same college, active, delivery role only', async () => {
    const ctx = await seed();
    const other = await setupCollege();
    const extra = await addUser(ctx.college, 'delivery');
    const gone = await addUser(ctx.college, 'delivery');
    gone.user.isActive = false;
    await gone.user.save();

    const res = await request(app).get('/api/canteen/delivery-staff').set(A(ctx.users.canteen));
    expect(res.status).toBe(200);
    const ids = res.body.deliveryStaff.map((u) => u.id.toString());
    expect(ids).toContain(String(ctx.users.delivery.user._id));
    expect(ids).toContain(String(extra.user._id));
    expect(ids).not.toContain(String(gone.user._id));
    expect(ids).not.toContain(String(other.users.delivery.user._id));
    expect(res.body.deliveryStaff.every((u) => u.role === 'delivery')).toBe(true);
  });
});

describe('Delivery person permissions', () => {
  test('sees and acts on ONLY their own assignments', async () => {
    const ctx = await seed();
    const d2 = await addUser(ctx.college, 'delivery');
    const o1 = await placeOrder(ctx);
    const o2 = await placeOrder(ctx);
    const o3 = await placeOrder(ctx); // never assigned
    for (const id of [o1, o2]) {
      await canteen(ctx, id, 'accept');
      await canteen(ctx, id, 'preparing');
      await canteen(ctx, id, 'ready');
    }
    await assign(ctx, o1, ctx.users.delivery);
    await assign(ctx, o2, d2);

    const mine = await request(app).get('/api/delivery/orders').set(A(ctx.users.delivery));
    expect(mine.status).toBe(200);
    expect(mine.body.orders.map((o) => o._id)).toEqual([o1]);

    // details: own = 200 with everything needed to deliver; others = 404
    const detail = await request(app).get(`/api/delivery/orders/${o1}`).set(A(ctx.users.delivery));
    expect(detail.status).toBe(200);
    expect(detail.body.order.location.name).toBe('Lab 3');
    expect(detail.body.order.customer.name).toBeTruthy();
    expect(detail.body.order.customer.email).toBeUndefined();
    expect(detail.body.order.items.length).toBe(1);
    for (const other of [o2, o3]) {
      expect((await request(app).get(`/api/delivery/orders/${other}`).set(A(ctx.users.delivery))).status).toBe(404);
      expect((await request(app).get(`/api/orders/${other}`).set(A(ctx.users.delivery))).status).toBe(404);
      expect((await request(app).get(`/api/orders/${other}/history`).set(A(ctx.users.delivery))).status).toBe(404);
      expect((await delivery(other, 'pickup', ctx.users.delivery)).status).toBe(404);
      expect((await delivery(other, 'deliver', ctx.users.delivery)).status).toBe(404);
    }
    expect(await statusOf(o2)).toBe('ASSIGNED'); // untouched
  });

  test('history lists only my delivered orders, newest first, paginated', async () => {
    const ctx = await seed();
    const d2 = await addUser(ctx.college, 'delivery');
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const id = await placeOrder(ctx);
      await canteen(ctx, id, 'accept');
      await canteen(ctx, id, 'preparing');
      await canteen(ctx, id, 'ready');
      await assign(ctx, id, ctx.users.delivery);
      await delivery(id, 'pickup', ctx.users.delivery);
      await delivery(id, 'deliver', ctx.users.delivery);
      ids.push(id);
    }
    // an undelivered one and someone else's delivered one must not appear
    const pending = await placeOrder(ctx);
    await canteen(ctx, pending, 'accept');
    await canteen(ctx, pending, 'preparing');
    await canteen(ctx, pending, 'ready');
    await assign(ctx, pending, ctx.users.delivery);
    const theirs = await placeOrder(ctx);
    await canteen(ctx, theirs, 'accept');
    await canteen(ctx, theirs, 'preparing');
    await canteen(ctx, theirs, 'ready');
    await assign(ctx, theirs, d2);
    await delivery(theirs, 'pickup', d2);
    await delivery(theirs, 'deliver', d2);

    const hist = await request(app).get('/api/delivery/history').set(A(ctx.users.delivery));
    expect(hist.body.pagination.total).toBe(3);
    expect(hist.body.orders.map((o) => o._id)).toEqual([...ids].reverse());

    const page2 = await request(app).get('/api/delivery/history?limit=2&page=2').set(A(ctx.users.delivery));
    expect(page2.body.orders.length).toBe(1);

    const active = await request(app).get('/api/delivery/orders').set(A(ctx.users.delivery));
    expect(active.body.orders.map((o) => o._id)).toEqual([pending]);
  });
});

describe('Notifications', () => {
  const types = (res) => res.body.notifications.map((n) => n.type);

  test('every lifecycle event notifies the right person', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await delivery(id, 'pickup', ctx.users.delivery);
    await delivery(id, 'deliver', ctx.users.delivery);

    const student = await request(app).get('/api/notifications').set(A(ctx.users.student));
    expect(types(student).sort()).toEqual(
      ['DELIVERY_ASSIGNED', 'ORDER_ACCEPTED', 'ORDER_DELIVERED', 'ORDER_PICKED_UP', 'ORDER_PREPARING', 'ORDER_READY'].sort()
    );
    expect(student.body.unreadCount).toBe(6);
    expect(student.body.notifications.every((n) => String(n.order) === id)).toBe(true);

    const driver = await request(app).get('/api/notifications').set(A(ctx.users.delivery));
    expect(types(driver)).toEqual(['DELIVERY_ASSIGNED']);

    // canteen/teacher got nothing
    expect((await request(app).get('/api/notifications').set(A(ctx.users.canteen))).body.notifications.length).toBe(0);
    expect((await request(app).get('/api/notifications').set(A(ctx.users.teacher))).body.notifications.length).toBe(0);
  });

  test('rejection notifies the customer with the reason', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'reject', { reason: 'Kitchen closed' });
    const res = await request(app).get('/api/notifications').set(A(ctx.users.student));
    expect(types(res)).toEqual(['ORDER_REJECTED']);
    expect(res.body.notifications[0].message).toContain('Kitchen closed');
  });

  test('staff cancellation notifies the customer and the assigned delivery person', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    await assign(ctx, id, ctx.users.delivery);
    await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.canteen)).send({ reason: 'Out of stock' });
    expect(types(await request(app).get('/api/notifications').set(A(ctx.users.student)))).toContain('ORDER_CANCELLED');
    expect(types(await request(app).get('/api/notifications').set(A(ctx.users.delivery)))).toContain('ORDER_CANCELLED');
  });

  test('a customer cancelling their own order is not notified about it', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.student)).send({});
    const res = await request(app).get('/api/notifications').set(A(ctx.users.student));
    expect(res.body.notifications.length).toBe(0);
  });

  test('unread filter, unread count, mark one read, mark all read', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');

    const unread = await request(app).get('/api/notifications/unread-count').set(A(ctx.users.student));
    expect(unread.body.unreadCount).toBe(2);

    const list = await request(app).get('/api/notifications').set(A(ctx.users.student));
    const first = list.body.notifications[0];
    const read = await request(app).patch(`/api/notifications/${first._id}/read`).set(A(ctx.users.student));
    expect(read.status).toBe(200);
    expect(read.body.notification.isRead).toBe(true);
    expect(read.body.notification.readAt).toBeTruthy();
    // idempotent
    expect((await request(app).patch(`/api/notifications/${first._id}/read`).set(A(ctx.users.student))).status).toBe(200);

    const onlyUnread = await request(app).get('/api/notifications?unread=true').set(A(ctx.users.student));
    expect(onlyUnread.body.notifications.length).toBe(1);
    expect(onlyUnread.body.unreadCount).toBe(1);

    const all = await request(app).post('/api/notifications/read-all').set(A(ctx.users.student));
    expect(all.body.updated).toBe(1);
    expect((await request(app).get('/api/notifications/unread-count').set(A(ctx.users.student))).body.unreadCount).toBe(0);
  });

  test("cannot read or mark someone else's notification (404)", async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    const mine = await request(app).get('/api/notifications').set(A(ctx.users.student));
    const nid = mine.body.notifications[0]._id;

    expect((await request(app).patch(`/api/notifications/${nid}/read`).set(A(ctx.users.teacher))).status).toBe(404);
    expect((await request(app).patch(`/api/notifications/${nid}/read`).set(A(ctx.users.canteen))).status).toBe(404);
    expect((await request(app).patch('/api/notifications/bad-id/read').set(A(ctx.users.student))).status).toBe(400);
    expect((await request(app).get('/api/notifications?unread=maybe').set(A(ctx.users.student))).status).toBe(400);
  });

  test('notification paging', async () => {
    const ctx = await seed();
    const id = await placeOrder(ctx);
    await canteen(ctx, id, 'accept');
    await canteen(ctx, id, 'preparing');
    await canteen(ctx, id, 'ready');
    const res = await request(app).get('/api/notifications?limit=2&page=2').set(A(ctx.users.student));
    expect(res.body.notifications.length).toBe(1);
    expect(res.body.pagination.total).toBe(3);
  });
});

describe('Canteen order queues', () => {
  test('views: incoming (oldest first), active, completed, closed; search and status filter', async () => {
    const ctx = await seed();
    const a = await placeOrder(ctx);
    const b = await placeOrder(ctx);
    const c = await placeOrder(ctx);
    const d = await placeOrder(ctx);
    await canteen(ctx, b, 'accept');
    await canteen(ctx, c, 'reject', { reason: 'no' });
    await canteen(ctx, d, 'accept');
    await canteen(ctx, d, 'preparing');
    await canteen(ctx, d, 'ready');
    await assign(ctx, d, ctx.users.delivery);
    await delivery(d, 'pickup', ctx.users.delivery);
    await delivery(d, 'deliver', ctx.users.delivery);

    const get = (q) => request(app).get(`/api/canteen/orders${q}`).set(A(ctx.users.canteen));
    expect((await get('?view=incoming')).body.orders.map((o) => o._id)).toEqual([a]);
    expect((await get('?view=pending')).body.orders.map((o) => o._id)).toEqual([a]);
    expect((await get('?view=active')).body.orders.map((o) => o._id)).toEqual([b]);
    expect((await get('?view=completed')).body.orders.map((o) => o._id)).toEqual([d]);
    expect((await get('?view=closed')).body.orders.map((o) => o._id)).toEqual([c]);
    expect((await get('')).body.pagination.total).toBe(4);
    expect((await get('?status=REJECTED')).body.orders.length).toBe(1);
    expect((await get('?search=000002')).body.orders.map((o) => o._id)).toEqual([b]);
    expect((await get('?view=bogus')).status).toBe(400);
    expect((await get('?status=BOGUS')).status).toBe(400);
    expect((await get('?date=2026-02-30')).status).toBe(400);

    const first = (await get('?view=all&limit=1')).body.orders[0];
    expect(first.customer.name).toBeTruthy();
    expect(first.customer.email).toBeUndefined();
  });
});
