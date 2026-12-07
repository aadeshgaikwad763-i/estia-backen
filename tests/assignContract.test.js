const dbSetup = require('./setup');
const {
  app, request, authHeader, login, setupCollege, addUser, createCategoryDirect, createFoodDirect, orderBody, unique,
} = require('./helpers');
const Order = require('../src/models/Order');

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
async function place(ctx, body) {
  const res = await request(app).post('/api/orders').set(A(ctx.users.student))
    .set('Idempotency-Key', unique('idem'))
    .send(body || orderBody([{ foodId: String(ctx.food._id), quantity: 2 }]));
  return res;
}
const step = (ctx, id, action) => request(app).post(`/api/canteen/orders/${id}/${action}`).set(A(ctx.users.canteen)).send({});
async function toReady(ctx) {
  const id = (await place(ctx)).body.order._id;
  for (const a of ['accept', 'preparing', 'ready']) await step(ctx, id, a);
  return id;
}
const assign = (id, user, personId) =>
  request(app).post(`/api/orders/${id}/assign`).set(A(user)).send({ deliveryPersonId: String(personId) });

describe('POST /api/orders/:orderId/assign (agreed contract)', () => {
  test('canteen assigns a READY order: status ASSIGNED, timestamps and assigner stored', async () => {
    const ctx = await seed();
    const id = await toReady(ctx);
    const res = await assign(id, ctx.users.canteen, ctx.users.delivery.user._id);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('ASSIGNED');
    expect(res.body.order.assignedAt).toBeTruthy();
    expect(String(res.body.order.assignedDelivery._id)).toBe(String(ctx.users.delivery.user._id));
    const row = await Order.findById(id);
    expect(String(row.assignedBy)).toBe(String(ctx.users.canteen.user._id));
  });

  test('admin may assign; student/teacher/delivery get 403; anonymous 401', async () => {
    const ctx = await seed();
    const id = await toReady(ctx);
    for (const role of ['student', 'teacher', 'delivery']) {
      expect((await assign(id, ctx.users[role], ctx.users.delivery.user._id)).status).toBe(403);
    }
    const anon = await request(app).post(`/api/orders/${id}/assign`).send({ deliveryPersonId: String(ctx.users.delivery.user._id) });
    expect(anon.status).toBe(401);
    expect((await assign(id, ctx.users.admin, ctx.users.delivery.user._id)).status).toBe(200);
  });

  test('rejected unless the order is READY (409) and never twice (409)', async () => {
    const ctx = await seed();
    const id = (await place(ctx)).body.order._id;
    expect((await assign(id, ctx.users.canteen, ctx.users.delivery.user._id)).status).toBe(409); // PLACED
    await step(ctx, id, 'accept');
    expect((await assign(id, ctx.users.canteen, ctx.users.delivery.user._id)).status).toBe(409); // ACCEPTED
    await step(ctx, id, 'preparing');
    expect((await assign(id, ctx.users.canteen, ctx.users.delivery.user._id)).status).toBe(409); // PREPARING
    await step(ctx, id, 'ready');
    expect((await assign(id, ctx.users.canteen, ctx.users.delivery.user._id)).status).toBe(200);
    const d2 = await addUser(ctx.college, 'delivery');
    expect((await assign(id, ctx.users.canteen, d2.user._id)).status).toBe(409);
  });

  test('delivery person must exist, be a delivery user, and be in the same college', async () => {
    const ctx = await seed();
    const other = await setupCollege();
    const id = await toReady(ctx);
    expect((await assign(id, ctx.users.canteen, '64b7f0a2c1d4e5f6a7b8c9d0')).status).toBe(404);
    expect((await assign(id, ctx.users.canteen, ctx.users.student.user._id)).status).toBe(404);
    expect((await assign(id, ctx.users.canteen, other.users.delivery.user._id)).status).toBe(404);
    const bad = await request(app).post(`/api/orders/${id}/assign`).set(A(ctx.users.canteen)).send({ deliveryPersonId: 'nope' });
    expect(bad.status).toBe(400);
    expect((await Order.findById(id)).status).toBe('READY');
  });

  test('another college cannot assign this order (404)', async () => {
    const ctx = await seed();
    const other = await setupCollege();
    const id = await toReady(ctx);
    expect((await assign(id, other.users.canteen, other.users.delivery.user._id)).status).toBe(404);
  });

  test('legacy canteen alias and deliveryUserId field still work', async () => {
    const ctx = await seed();
    const id = await toReady(ctx);
    const res = await request(app).post(`/api/canteen/orders/${id}/assign`).set(A(ctx.users.canteen))
      .send({ deliveryUserId: String(ctx.users.delivery.user._id) });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('ASSIGNED');
  });

  test('after assignment the delivery person sees it, picks up and delivers; dashboard counts update', async () => {
    const ctx = await seed();
    const id = await toReady(ctx);
    await assign(id, ctx.users.canteen, ctx.users.delivery.user._id);

    let dash = await request(app).get('/api/delivery/dashboard').set(A(ctx.users.delivery));
    expect(dash.status).toBe(200);
    expect(dash.body.stats.assignedOrders).toBe(1);
    expect(dash.body.stats.activeOrders).toBe(1);

    const list = await request(app).get('/api/delivery/orders').set(A(ctx.users.delivery));
    expect(list.body.orders.map((o) => o._id)).toEqual([id]);

    const picked = await request(app).post(`/api/delivery/orders/${id}/pickup`).set(A(ctx.users.delivery)).send({});
    expect(picked.body.order.status).toBe('PICKED_UP');
    const done = await request(app).post(`/api/delivery/orders/${id}/deliver`).set(A(ctx.users.delivery)).send({});
    expect(done.body.order.status).toBe('DELIVERED');

    dash = await request(app).get('/api/delivery/dashboard').set(A(ctx.users.delivery));
    expect(dash.body.stats.activeOrders).toBe(0);
    expect(dash.body.stats.totalDelivered).toBe(1);
    expect(dash.body.stats.deliveredToday).toBe(1);

    // other roles cannot use the delivery dashboard
    expect((await request(app).get('/api/delivery/dashboard').set(A(ctx.users.canteen))).status).toBe(403);
  });
});

describe('Shared location structure', () => {
  test('building / floor / room / instructions are stored and returned', async () => {
    const ctx = await seed();
    const res = await place(ctx, {
      items: [{ foodId: String(ctx.food._id), quantity: 1 }],
      location: { building: 'Main Block', floor: '2', room: 'Lab 204', instructions: 'Knock twice' },
    });
    expect(res.status).toBe(201);
    expect(res.body.order.location).toMatchObject({
      building: 'Main Block', floor: '2', room: 'Lab 204', name: 'Lab 204', instructions: 'Knock twice', notes: 'Knock twice',
    });
  });

  test('a location with neither name nor room is rejected', async () => {
    const ctx = await seed();
    const res = await place(ctx, { items: [{ foodId: String(ctx.food._id), quantity: 1 }], location: { building: 'Main' } });
    expect(res.status).toBe(400);
  });
});

describe('Profile and change password', () => {
  test('PATCH /api/auth/me updates only the name', async () => {
    const ctx = await seed();
    const res = await request(app).patch('/api/auth/me').set(A(ctx.users.student)).send({ name: 'New Name', role: 'admin', email: 'x@y.com' });
    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('New Name');
    expect(res.body.user.role).toBe('student');
    expect(res.body.user.email).toBe(ctx.users.student.email.toLowerCase());
    expect((await request(app).patch('/api/auth/me').set(A(ctx.users.student)).send({})).status).toBe(400);
  });

  test('change-password: wrong current -> 401, weak/same new -> 400, success rotates sessions', async () => {
    const ctx = await seed();
    const u = ctx.users.student;
    const first = await login(u.email, u.password);
    const post = (body) => request(app).post('/api/auth/change-password').set(A(u)).send(body);

    expect((await post({ currentPassword: 'wrong', newPassword: 'NewPass123' })).status).toBe(401);
    expect((await post({ currentPassword: u.password, newPassword: 'short1' })).status).toBe(400);
    expect((await post({ currentPassword: u.password, newPassword: 'onlyletters' })).status).toBe(400);
    expect((await post({ currentPassword: u.password, newPassword: u.password })).status).toBe(400);

    const ok = await post({ currentPassword: u.password, newPassword: 'NewPass123' });
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    expect(ok.body.refreshToken).toBeTruthy();

    // old refresh token is dead, old password no longer logs in, new one does
    expect((await request(app).post('/api/auth/refresh').send({ refreshToken: first.refreshToken })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: u.password })).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ email: u.email, password: 'NewPass123' })).status).toBe(200);
    expect((await request(app).post('/api/auth/change-password').send({})).status).toBe(401);
  });
});

describe('Sales and food reports', () => {
  async function deliveredOrder(ctx, qty) {
    const id = (await place(ctx, orderBody([{ foodId: String(ctx.food._id), quantity: qty }]))).body.order._id;
    for (const a of ['accept', 'preparing', 'ready']) await step(ctx, id, a);
    await assign(id, ctx.users.canteen, ctx.users.delivery.user._id);
    await request(app).post(`/api/delivery/orders/${id}/pickup`).set(A(ctx.users.delivery)).send({});
    await request(app).post(`/api/delivery/orders/${id}/deliver`).set(A(ctx.users.delivery)).send({});
    return id;
  }

  test('daily + monthly sales and best sellers count only DELIVERED orders of this college', async () => {
    const ctx = await seed();
    const other = await setupCollege();
    await deliveredOrder(ctx, 2); // Rs 100
    await deliveredOrder(ctx, 1); // Rs 50
    await place(ctx); // PLACED: must not count
    const c2 = await createCategoryDirect(other.college);
    const f2 = await createFoodDirect(other.college, c2, { name: 'Other', price: 999 });
    await request(app).post('/api/orders').set(A(other.users.student)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(f2._id), quantity: 1 }]));

    const daily = await request(app).get('/api/canteen/reports/sales?period=daily').set(A(ctx.users.canteen));
    expect(daily.status).toBe(200);
    expect(daily.body.report.summary).toEqual({ orders: 2, totalSales: 150 });
    expect(daily.body.report.rows.length).toBe(1);

    const monthly = await request(app).get('/api/canteen/reports/sales?period=monthly').set(A(ctx.users.admin));
    expect(monthly.body.report.rows[0].period).toMatch(/^\d{4}-\d{2}$/);
    expect(monthly.body.report.rows[0].totalSales).toBe(150);

    const foods = await request(app).get('/api/canteen/reports/foods').set(A(ctx.users.canteen));
    expect(foods.body.foods[0]).toMatchObject({ name: 'Sandwich', quantitySold: 3, revenue: 150 });

    expect((await request(app).get('/api/canteen/reports/sales?period=weekly').set(A(ctx.users.canteen))).status).toBe(400);
    expect((await request(app).get('/api/canteen/reports/sales?from=2026-13-40').set(A(ctx.users.canteen))).status).toBe(400);
    expect((await request(app).get('/api/canteen/reports/sales').set(A(ctx.users.student))).status).toBe(403);
  });
});
