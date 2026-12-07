const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege, createCategoryDirect, createFoodDirect, orderBody, unique } = require('./helpers');
const Food = require('../src/models/Food');
const Order = require('../src/models/Order');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (u) => authHeader(u.token);

async function twoColleges() {
  const a = await setupCollege();
  const b = await setupCollege();
  const catA = await createCategoryDirect(a.college, 'Snacks');
  const foodA = await createFoodDirect(a.college, catA, { name: 'A-Samosa', price: 20 });
  const catB = await createCategoryDirect(b.college, 'Snacks');
  const foodB = await createFoodDirect(b.college, catB, { name: 'B-Samosa', price: 25 });
  const orderRes = await request(app).post('/api/orders').set(A(a.users.student)).set('Idempotency-Key', unique('idem'))
    .send(orderBody([{ foodId: String(foodA._id), quantity: 1 }]));
  return { a, b, catA, foodA, catB, foodB, orderA: orderRes.body.order._id };
}

describe('Tenant isolation - menu', () => {
  test("College B cannot read, edit, toggle or delete College A's food (404)", async () => {
    const { b, foodA } = await twoColleges();
    const id = String(foodA._id);
    expect((await request(app).get(`/api/foods/${id}`).set(A(b.users.canteen))).status).toBe(404);
    expect((await request(app).put(`/api/foods/${id}`).set(A(b.users.canteen)).send({ price: 1 })).status).toBe(404);
    expect((await request(app).patch(`/api/foods/${id}/availability`).set(A(b.users.canteen)).send({ isAvailable: false })).status).toBe(404);
    expect((await request(app).delete(`/api/foods/${id}`).set(A(b.users.admin))).status).toBe(404);
    const still = await Food.findById(id);
    expect(still.pricePaise).toBe(2000);
    expect(still.isAvailable).toBe(true);
  });

  test("menu list never includes another college's food", async () => {
    const { a, b } = await twoColleges();
    const resA = await request(app).get('/api/foods').set(A(a.users.canteen));
    const resB = await request(app).get('/api/foods').set(A(b.users.student));
    expect(resA.body.foods.map((f) => f.name)).toEqual(['A-Samosa']);
    expect(resB.body.foods.map((f) => f.name)).toEqual(['B-Samosa']);
  });

  test("cannot create a food in another college via categoryId or a spoofed college field", async () => {
    const { a, b, catA } = await twoColleges();
    const viaCategory = await request(app).post('/api/foods').set(A(b.users.canteen)).send({ name: 'Sneaky', price: 10, categoryId: String(catA._id) });
    expect(viaCategory.status).toBe(400);

    const catB = (await request(app).get('/api/categories').set(A(b.users.canteen))).body.categories[0];
    const spoof = await request(app).post('/api/foods').set(A(b.users.canteen))
      .send({ name: 'Spoof', price: 10, categoryId: String(catB._id), college: String(a.college._id), collegeId: String(a.college._id) });
    expect(spoof.status).toBe(201);
    expect(String((await Food.findById(spoof.body.food._id)).college)).toBe(String(b.college._id));
  });

  test("categories are isolated too", async () => {
    const { b, catA } = await twoColleges();
    expect((await request(app).put(`/api/categories/${catA._id}`).set(A(b.users.canteen)).send({ name: 'Hacked' })).status).toBe(404);
    expect((await request(app).delete(`/api/categories/${catA._id}`).set(A(b.users.canteen))).status).toBe(404);
  });
});

describe('Tenant isolation - orders', () => {
  test("College B cannot order College A's food (400 - it does not exist for them)", async () => {
    const { b, foodA } = await twoColleges();
    const res = await request(app).post('/api/orders').set(A(b.users.student)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(foodA._id), quantity: 1 }]));
    expect(res.status).toBe(400);
    expect(await Order.countDocuments({ college: b.college._id })).toBe(0);
  });

  test("College B users (any role) cannot see or touch College A's order", async () => {
    const { b, orderA } = await twoColleges();
    for (const role of ['student', 'teacher', 'admin', 'canteen', 'delivery']) {
      expect((await request(app).get(`/api/orders/${orderA}`).set(A(b.users[role]))).status).toBe(404);
      expect((await request(app).get(`/api/orders/${orderA}/history`).set(A(b.users[role]))).status).toBe(404);
    }
    for (const action of ['accept', 'reject', 'preparing', 'ready']) {
      const res = await request(app).post(`/api/canteen/orders/${orderA}/${action}`).set(A(b.users.canteen)).send({ reason: 'x' });
      expect(res.status).toBe(404);
    }
    expect((await request(app).post(`/api/orders/${orderA}/cancel`).set(A(b.users.admin)).send({})).status).toBe(404);
    expect((await Order.findById(orderA)).status).toBe('PLACED');
  });

  test("College B canteen's queue and dashboard exclude College A orders", async () => {
    const { b } = await twoColleges();
    const queue = await request(app).get('/api/canteen/orders').set(A(b.users.canteen));
    expect(queue.body.orders.length).toBe(0);
    const dash = await request(app).get('/api/canteen/dashboard').set(A(b.users.canteen));
    expect(dash.body.stats.totalOrders).toBe(0);
  });

  test('assignment cannot cross colleges in either direction', async () => {
    const { a, b, orderA } = await twoColleges();
    for (const st of ['accept', 'preparing', 'ready']) await request(app).post(`/api/canteen/orders/${orderA}/${st}`).set(A(a.users.canteen)).send({});
    // B's canteen cannot assign A's order, even to B's own delivery person
    expect((await request(app).post(`/api/orders/${orderA}/assign`).set(A(b.users.canteen)).send({ deliveryPersonId: String(b.users.delivery.user._id) })).status).toBe(404);
    // A's canteen cannot assign B's delivery person to A's order
    expect((await request(app).post(`/api/orders/${orderA}/assign`).set(A(a.users.canteen)).send({ deliveryPersonId: String(b.users.delivery.user._id) })).status).toBe(404);
    expect((await Order.findById(orderA)).assignedDelivery).toBeNull();
  });

  test("a College B delivery person cannot see College A's assignment", async () => {
    const { a, b, orderA } = await twoColleges();
    for (const st of ['accept', 'preparing', 'ready']) await request(app).post(`/api/canteen/orders/${orderA}/${st}`).set(A(a.users.canteen)).send({});
    await request(app).post(`/api/orders/${orderA}/assign`).set(A(a.users.canteen)).send({ deliveryPersonId: String(a.users.delivery.user._id) });
    expect((await request(app).get(`/api/delivery/orders/${orderA}`).set(A(b.users.delivery))).status).toBe(404);
    expect((await request(app).post(`/api/delivery/orders/${orderA}/pickup`).set(A(b.users.delivery)).send({})).status).toBe(404);
    expect((await request(app).get('/api/delivery/orders').set(A(b.users.delivery))).body.orders.length).toBe(0);
  });

  test("notifications are per-user and per-college", async () => {
    const { a, b, orderA } = await twoColleges();
    await request(app).post(`/api/canteen/orders/${orderA}/accept`).set(A(a.users.canteen)).send({});
    expect((await request(app).get('/api/notifications').set(A(a.users.student))).body.notifications.length).toBe(1);
    for (const role of ['student', 'teacher', 'admin', 'canteen', 'delivery']) {
      expect((await request(app).get('/api/notifications').set(A(b.users[role]))).body.notifications.length).toBe(0);
    }
  });

  test('order numbers do not collide or leak across colleges', async () => {
    const { b, foodB, orderA } = await twoColleges();
    const resB = await request(app).post('/api/orders').set(A(b.users.student)).set('Idempotency-Key', unique('idem'))
      .send(orderBody([{ foodId: String(foodB._id), quantity: 1 }]));
    expect(resB.body.order.orderNumber).toBe('ORD-000001');
    expect(resB.body.order._id).not.toBe(orderA);
  });
});
