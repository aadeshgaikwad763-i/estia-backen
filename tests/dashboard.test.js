const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege, createOrderDirect } = require('./helpers');
const { getBusinessDayRange } = require('../src/utils/businessTime');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (u) => authHeader(u.token);
const MIN = 60 * 1000;

describe('Dashboard statistics (IST business day)', () => {
  async function build() {
    const ctx = await setupCollege();
    const day = getBusinessDayRange(); // today in IST, as the server sees it
    const todayAt = new Date(day.start.getTime() + 5 * MIN); // 00:05 IST today
    const justBefore = new Date(day.start.getTime() - 1 * MIN); // 23:59 IST YESTERDAY
    const customer = ctx.users.student.user;
    const make = (o) => createOrderDirect({ college: ctx.college, customer, ...o });

    // created today
    await make({ status: 'PLACED', createdAt: todayAt, totalPaise: 10000 });
    await make({ status: 'PLACED', createdAt: todayAt, totalPaise: 10000 });
    await make({ status: 'ACCEPTED', createdAt: todayAt, totalPaise: 20000 });
    await make({ status: 'PREPARING', createdAt: todayAt, totalPaise: 20000 });
    await make({ status: 'READY', createdAt: todayAt, totalPaise: 20000 });
    await make({ status: 'PICKED_UP', createdAt: todayAt, totalPaise: 20000 });
    await make({ status: 'DELIVERED', createdAt: todayAt, deliveredAt: todayAt, totalPaise: 12550 }); // Rs 125.50
    await make({ status: 'DELIVERED', createdAt: todayAt, deliveredAt: todayAt, totalPaise: 30000 }); // Rs 300
    await make({ status: 'CANCELLED', createdAt: todayAt, totalPaise: 99900 }); // never revenue
    await make({ status: 'REJECTED', createdAt: todayAt, totalPaise: 99900 }); // never revenue

    // created at 23:59 IST yesterday, delivered today -> not a "today's order" but IS today's revenue
    await make({ status: 'DELIVERED', createdAt: justBefore, deliveredAt: todayAt, totalPaise: 5000 }); // Rs 50
    // created AND delivered yesterday -> neither
    await make({ status: 'DELIVERED', createdAt: justBefore, deliveredAt: justBefore, totalPaise: 77700 });
    // yesterday, still pending
    await make({ status: 'PLACED', createdAt: justBefore, totalPaise: 10000 });

    return { ...ctx, day, justBefore, todayAt };
  }

  test('all six requested numbers are correct', async () => {
    const { users } = await build();
    const res = await request(app).get('/api/canteen/dashboard').set(A(users.canteen));
    expect(res.status).toBe(200);
    const s = res.body.stats;

    expect(s.totalOrders).toBe(13);
    expect(s.pendingOrders).toBe(3); // PLACED: 2 today + 1 yesterday
    expect(s.activeOrders).toBe(4); // ACCEPTED, PREPARING, READY, PICKED_UP (ASSIGNED also counts)
    expect(s.completedOrders).toBe(4); // DELIVERED (all days)
    expect(s.rejectedOrders).toBe(1);
    expect(s.cancelledOrders).toBe(1);
    expect(s.todaysOrders).toBe(10); // created inside today's IST day
    expect(s.todaysRevenue).toBe(475.5); // 125.50 + 300 + 50 (delivered today); cancelled/rejected/yesterday excluded
    expect(s.todaysCompletedOrders).toBe(3);
    expect(s.timezone).toBe('Asia/Kolkata');
    expect(s.date).toBe(getBusinessDayRange().date);
  });

  test('IST boundary: an order created at 23:59 IST yesterday is not today, 00:00 IST today is', async () => {
    const ctx = await setupCollege();
    const day = getBusinessDayRange();
    const mk = (createdAt) => createOrderDirect({ college: ctx.college, customer: ctx.users.student.user, createdAt });
    await mk(new Date(day.start.getTime() - 1)); // 1 ms before midnight IST
    await mk(new Date(day.start.getTime())); // exactly midnight IST
    await mk(new Date(day.end.getTime() - 1)); // last ms of today IST
    await mk(new Date(day.end.getTime())); // exactly next midnight IST -> tomorrow
    const res = await request(app).get('/api/canteen/dashboard').set(A(ctx.users.admin));
    expect(res.body.stats.todaysOrders).toBe(2);
    expect(res.body.stats.totalOrders).toBe(4);
  });

  test('?date= reports another business day', async () => {
    const { users, day } = await build();
    const yesterday = new Date(day.start.getTime() - 12 * 60 * MIN);
    const ymd = getBusinessDayRange(yesterday).date;
    const res = await request(app).get(`/api/canteen/dashboard?date=${ymd}`).set(A(users.canteen));
    expect(res.status).toBe(200);
    expect(res.body.stats.date).toBe(ymd);
    expect(res.body.stats.todaysOrders).toBe(3); // the three created at 23:59 IST that day
    expect(res.body.stats.todaysRevenue).toBe(777); // only the one delivered that day
    expect(res.body.stats.totalOrders).toBe(13); // lifetime counts are unaffected
  });

  test('bad ?date= -> 400', async () => {
    const { users } = await setupCollege();
    for (const d of ['2026-02-30', 'yesterday', '10/03/2026']) {
      expect((await request(app).get(`/api/canteen/dashboard?date=${encodeURIComponent(d)}`).set(A(users.canteen))).status).toBe(400);
    }
  });

  test('empty college -> zeros, not errors', async () => {
    const { users } = await setupCollege();
    const res = await request(app).get('/api/canteen/dashboard').set(A(users.canteen));
    expect(res.status).toBe(200);
    expect(res.body.stats).toMatchObject({
      totalOrders: 0, pendingOrders: 0, activeOrders: 0, completedOrders: 0, todaysOrders: 0, todaysRevenue: 0,
    });
  });

  test("another college's orders are never counted", async () => {
    const a = await build();
    const b = await setupCollege();
    await createOrderDirect({ college: b.college, customer: b.users.student.user, status: 'DELIVERED', createdAt: a.todayAt, deliveredAt: a.todayAt, totalPaise: 100000 });
    const resA = await request(app).get('/api/canteen/dashboard').set(A(a.users.canteen));
    expect(resA.body.stats.totalOrders).toBe(13);
    expect(resA.body.stats.todaysRevenue).toBe(475.5);
    const resB = await request(app).get('/api/canteen/dashboard').set(A(b.users.canteen));
    expect(resB.body.stats.totalOrders).toBe(1);
    expect(resB.body.stats.todaysRevenue).toBe(1000);
  });

  test('only canteen and admin may read it', async () => {
    const { users } = await setupCollege();
    expect((await request(app).get('/api/canteen/dashboard').set(A(users.canteen))).status).toBe(200);
    expect((await request(app).get('/api/canteen/dashboard').set(A(users.admin))).status).toBe(200);
    for (const role of ['student', 'teacher', 'delivery']) {
      expect((await request(app).get('/api/canteen/dashboard').set(A(users[role]))).status).toBe(403);
    }
  });

  test('revenue comes from the real order flow too (end to end)', async () => {
    const { createCategoryDirect, createFoodDirect, orderBody, unique } = require('./helpers');
    const ctx = await setupCollege();
    const cat = await createCategoryDirect(ctx.college);
    const food = await createFoodDirect(ctx.college, cat, { name: 'Thali', price: 85.5 });
    const place = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(food._id), quantity: 2 }]));
    const id = place.body.order._id;
    const c = (a) => request(app).post(`/api/canteen/orders/${id}/${a}`).set(A(ctx.users.canteen)).send({});

    let stats = (await request(app).get('/api/canteen/dashboard').set(A(ctx.users.canteen))).body.stats;
    expect([stats.pendingOrders, stats.activeOrders, stats.completedOrders, stats.todaysRevenue]).toEqual([1, 0, 0, 0]);

    await c('accept');
    await c('preparing');
    await c('ready');
    await request(app).post(`/api/orders/${id}/assign`).set(A(ctx.users.canteen)).send({ deliveryPersonId: String(ctx.users.delivery.user._id) });
    stats = (await request(app).get('/api/canteen/dashboard').set(A(ctx.users.canteen))).body.stats;
    expect([stats.pendingOrders, stats.activeOrders, stats.completedOrders, stats.todaysRevenue]).toEqual([0, 1, 0, 0]);

    await request(app).post(`/api/delivery/orders/${id}/pickup`).set(A(ctx.users.delivery)).send({});
    await request(app).post(`/api/delivery/orders/${id}/deliver`).set(A(ctx.users.delivery)).send({});
    stats = (await request(app).get('/api/canteen/dashboard').set(A(ctx.users.canteen))).body.stats;
    expect([stats.pendingOrders, stats.activeOrders, stats.completedOrders, stats.todaysOrders, stats.todaysRevenue]).toEqual([0, 0, 1, 1, 171]);
  });
});
