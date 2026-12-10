const dbSetup = require('./setup');
const {
  app, request, authHeader, setupCollege, addUser, createCategoryDirect, createFoodDirect, orderBody, unique,
} = require('./helpers');
const Order = require('../src/models/Order');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (u) => authHeader(u.token);

async function seed() {
  const ctx = await setupCollege();
  const cat = await createCategoryDirect(ctx.college);
  const sandwich = await createFoodDirect(ctx.college, cat, { name: 'Sandwich', price: 49.5 });
  const biryani = await createFoodDirect(ctx.college, cat, { name: 'Biryani', price: 120.25 });
  const off = await createFoodDirect(ctx.college, cat, { name: 'Sold Out Item', price: 30, isAvailable: false });
  return { ...ctx, cat, sandwich, biryani, off };
}

const place = (ctx, items, extra) =>
  request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send(orderBody(items, extra));

describe('Order creation and server-side totals', () => {
  test('total is computed on the server from DB prices and ignores any client price/total', async () => {
    const ctx = await seed();
    const res = await place(
      ctx,
      [
        { foodId: String(ctx.sandwich._id), quantity: 2, price: 1, unitPrice: 1 },
        { foodId: String(ctx.biryani._id), quantity: 3, price: 1 },
      ],
      { totalAmount: 1, total: 1, status: 'DELIVERED', customer: 'someone-else' }
    );
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const o = res.body.order;
    expect(o.id).toBe(String(o._id));
    expect(o.totalAmount).toBe(459.75); // 2*49.50 + 3*120.25
    expect(o.itemCount).toBe(5);
    expect(o.status).toBe('PLACED');
    expect(o.orderNumber).toBe('ORD-000001');
    expect(o.items.map((i) => [i.name, i.unitPrice, i.quantity, i.lineTotal])).toEqual([
      ['Sandwich', 49.5, 2, 99],
      ['Biryani', 120.25, 3, 360.75],
    ]);
    expect(o.items[0].unitPricePaise).toBeUndefined();
    expect(o.customer.name).toBeTruthy();
    expect(String(o.customer._id)).toBe(String(ctx.users.student.user._id)); // not 'someone-else'
    expect(o.location).toMatchObject({ kind: 'lab', name: 'Lab 3', notes: '' });
  });

  test('integer arithmetic: 3 x Rs 0.10 is exactly Rs 0.30', async () => {
    const ctx = await seed();
    const cheap = await createFoodDirect(ctx.college, ctx.cat, { name: 'Toffee', price: 0.1 });
    const res = await place(ctx, [{ foodId: String(cheap._id), quantity: 3 }]);
    expect(res.body.order.totalAmount).toBe(0.3);
  });

  test('duplicate lines for the same food are merged', async () => {
    const ctx = await seed();
    const id = String(ctx.sandwich._id);
    const res = await place(ctx, [{ foodId: id, quantity: 2 }, { foodId: id, quantity: 1 }]);
    expect(res.status).toBe(201);
    expect(res.body.order.items.length).toBe(1);
    expect(res.body.order.items[0].quantity).toBe(3);
    expect(res.body.order.totalAmount).toBe(148.5);
  });

  test('merged duplicates still respect the per-item quantity limit', async () => {
    const ctx = await seed();
    const id = String(ctx.sandwich._id);
    const res = await place(ctx, [{ foodId: id, quantity: 15 }, { foodId: id, quantity: 15 }]);
    expect(res.status).toBe(400);
  });

  test('teachers can order too; order numbers increase per college', async () => {
    const ctx = await seed();
    const first = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const teacher = await request(app).post('/api/orders').set(A(ctx.users.teacher)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(ctx.sandwich._id), quantity: 1 }]));
    expect(first.body.order.orderNumber).toBe('ORD-000001');
    expect(teacher.status).toBe(201);
    expect(teacher.body.order.orderNumber).toBe('ORD-000002');

    const other = await seed();
    const o2 = await request(app).post('/api/orders').set(A(other.users.student)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(other.sandwich._id), quantity: 1 }]));
    expect(o2.body.order.orderNumber).toBe('ORD-000001'); // separate sequence per college
  });

  test('concurrent orders get unique order numbers', async () => {
    const ctx = await seed();
    const students = await Promise.all([1, 2, 3, 4, 5].map(() => addUser(ctx.college, 'student')));
    const results = await Promise.all(
      students.map((s) =>
        request(app).post('/api/orders').set(A(s)).set('Idempotency-Key', unique('idem')).send(orderBody([{ foodId: String(ctx.sandwich._id), quantity: 1 }]))
      )
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const numbers = results.map((r) => r.body.order.orderNumber);
    expect(new Set(numbers).size).toBe(5);
  });

  test('price snapshot: later price changes and deletion do not change an existing order', async () => {
    const ctx = await seed();
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 2 }]);
    const id = created.body.order._id;

    await request(app).put(`/api/foods/${ctx.sandwich._id}`).set(A(ctx.users.canteen)).send({ price: 999, name: 'Renamed' });
    await request(app).delete(`/api/foods/${ctx.sandwich._id}`).set(A(ctx.users.canteen));

    const fetched = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(fetched.status).toBe(200);
    expect(fetched.body.order.totalAmount).toBe(99);
    expect(fetched.body.order.items[0].name).toBe('Sandwich');
    expect(fetched.body.order.items[0].unitPrice).toBe(49.5);
  });

  test('validation failures -> 400', async () => {
    const ctx = await seed();
    const id = String(ctx.sandwich._id);
    const loc = { kind: 'lab', name: 'Lab 3' };
    const bad = [
      { items: [], location: loc },
      { location: loc },
      { items: 'x', location: loc },
      { items: [{ foodId: id, quantity: 0 }], location: loc },
      { items: [{ foodId: id, quantity: -1 }], location: loc },
      { items: [{ foodId: id, quantity: 1.5 }], location: loc },
      { items: [{ foodId: id, quantity: 21 }], location: loc },
      { items: [{ foodId: id, quantity: '2; drop' }], location: loc },
      { items: [{ foodId: 'abc', quantity: 1 }], location: loc },
      { items: [{ quantity: 1 }], location: loc },
      { items: ['x'], location: loc },
      { items: [{ foodId: id, quantity: 1 }] },
      { items: [{ foodId: id, quantity: 1 }], location: { kind: 'garden', name: 'x' } },
      { items: [{ foodId: id, quantity: 1 }], location: { kind: 'lab' } },
      { items: [{ foodId: id, quantity: 1 }], location: 'Lab 3' },
      { items: [{ foodId: '64b7f0a2c1d4e5f6a7b8c9d0', quantity: 1 }], location: loc }, // unknown food
    ];
    for (const body of bad) {
      const res = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send(body);
      expect(res.status).toBe(400);
    }
    expect(await Order.countDocuments()).toBe(0); // nothing leaked in
  });

  test('field-level details are reported', async () => {
    const ctx = await seed();
    const res = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send({
      items: [{ foodId: String(ctx.sandwich._id), quantity: 0 }],
      location: { kind: 'garden' },
    });
    const fields = res.body.details.map((d) => d.field);
    expect(fields).toContain('items[0].quantity');
    expect(fields).toContain('location.kind');
    expect(fields).toContain('location.name');
  });

  test('unavailable food -> 409, nothing created', async () => {
    const ctx = await seed();
    const res = await place(ctx, [{ foodId: String(ctx.off._id), quantity: 1 }]);
    expect(res.status).toBe(409);
    expect(await Order.countDocuments()).toBe(0);
  });

  test('only student/teacher can place orders', async () => {
    const ctx = await seed();
    const body = orderBody([{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    for (const role of ['canteen', 'admin', 'delivery']) {
      const res = await request(app).post('/api/orders').set(A(ctx.users[role])).send(body);
      expect(res.status).toBe(403);
    }
    expect((await request(app).post('/api/orders').send(body)).status).toBe(401);
  });
});

describe('Order retrieval and customer cancellation', () => {
  test('my orders lists only mine, newest first, with pagination and status filter', async () => {
    const ctx = await seed();
    const other = await addUser(ctx.college, 'student');
    const body = orderBody([{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const o1 = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send(body);
    const o2 = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem')).send(body);
    await request(app).post('/api/orders').set(A(other)).set('Idempotency-Key', unique('idem')).send(body);
    await request(app).post(`/api/orders/${o1.body.order._id}/cancel`).set(A(ctx.users.student)).send({});

    const mine = await request(app).get('/api/orders/my').set(A(ctx.users.student));
    expect(mine.status).toBe(200);
    expect(mine.body.pagination.total).toBe(2);
    expect(mine.body.orders[0]._id).toBe(o2.body.order._id);

    const cancelled = await request(app).get('/api/orders/my?status=CANCELLED').set(A(ctx.users.student));
    expect(cancelled.body.orders.length).toBe(1);

    const paged = await request(app).get('/api/orders/my?limit=1&page=2').set(A(ctx.users.student));
    expect(paged.body.orders.length).toBe(1);
    expect((await request(app).get('/api/orders/my?status=BOGUS').set(A(ctx.users.student))).status).toBe(400);

    // canteen has no "my orders"
    expect((await request(app).get('/api/orders/my').set(A(ctx.users.canteen))).status).toBe(403);
  });

  test("another student's order is a 404, not 403 and not data", async () => {
    const ctx = await seed();
    const other = await addUser(ctx.college, 'student');
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const id = created.body.order._id;

    for (const path of [`/api/orders/${id}`, `/api/orders/${id}/history`]) {
      const res = await request(app).get(path).set(A(other));
      expect(res.status).toBe(404);
      expect(res.body.order).toBeUndefined();
    }
    expect((await request(app).post(`/api/orders/${id}/cancel`).set(A(other)).send({})).status).toBe(404);
    // staff of the same college may see it
    expect((await request(app).get(`/api/orders/${id}`).set(A(ctx.users.canteen))).status).toBe(200);
    expect((await request(app).get(`/api/orders/${id}`).set(A(ctx.users.admin))).status).toBe(200);
  });

  test('customer can cancel while PLACED, with a reason; second cancel -> 409', async () => {
    const ctx = await seed();
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const id = created.body.order._id;

    const res = await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.student)).send({ reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('CANCELLED');
    expect(res.body.order.cancellationReason).toBe('Changed my mind');
    expect(res.body.order.cancelledAt).toBeTruthy();

    expect((await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.student)).send({})).status).toBe(409);
  });

  test('customer cannot cancel once the canteen has accepted (409)', async () => {
    const ctx = await seed();
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const id = created.body.order._id;
    await request(app).post(`/api/canteen/orders/${id}/accept`).set(A(ctx.users.canteen)).send({});

    const res = await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.student)).send({});
    expect(res.status).toBe(409);
    const still = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(still.body.order.status).toBe('ACCEPTED');
  });

  test('delivery users cannot use the cancel endpoint', async () => {
    const ctx = await seed();
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const res = await request(app).post(`/api/orders/${created.body.order._id}/cancel`).set(A(ctx.users.delivery)).send({});
    expect(res.status).toBe(403);
  });

  test('canteen can cancel an accepted order with a reason', async () => {
    const ctx = await seed();
    const created = await place(ctx, [{ foodId: String(ctx.sandwich._id), quantity: 1 }]);
    const id = created.body.order._id;
    await request(app).post(`/api/canteen/orders/${id}/accept`).set(A(ctx.users.canteen)).send({});
    const res = await request(app).post(`/api/orders/${id}/cancel`).set(A(ctx.users.canteen)).send({ reason: 'Out of stock' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('CANCELLED');
  });
});
