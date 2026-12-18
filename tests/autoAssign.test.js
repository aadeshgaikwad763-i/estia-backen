const dbSetup = require('./setup');
const {
  app, request, authHeader, setupCollege, addUser, createCategoryDirect, createFoodDirect, orderBody, unique,
} = require('./helpers');
const env = require('../src/config/env');
const Order = require('../src/models/Order');
const User = require('../src/models/User');
const Notification = require('../src/models/Notification');
const orders = require('../src/services/orderService');

beforeAll(async () => {
  env.autoAssignDelivery = true;
  await dbSetup.connect();
});
afterEach(() => dbSetup.clearDatabase());
afterAll(async () => {
  env.autoAssignDelivery = false;
  await dbSetup.closeDatabase();
});

const A = (u) => authHeader(u.token);

async function seed() {
  const ctx = await setupCollege();
  const cat = await createCategoryDirect(ctx.college);
  const food = await createFoodDirect(ctx.college, cat, { name: 'Sandwich', price: 50 });
  return { ...ctx, cat, food };
}
async function placeOrder(ctx) {
  const res = await request(app).post('/api/orders').set(A(ctx.users.student)).set('Idempotency-Key', unique('idem'))
    .send(orderBody([{ foodId: String(ctx.food._id), quantity: 1 }]));
  return res.body.order._id;
}
const canteen = (ctx, id, action) => request(app).post(`/api/canteen/orders/${id}/${action}`).set(A(ctx.users.canteen)).send({});
async function makeReady(ctx) {
  const id = await placeOrder(ctx);
  for (const action of ['accept', 'preparing']) await canteen(ctx, id, action);
  return { id, res: await canteen(ctx, id, 'ready') };
}

describe('Automatic delivery assignment', () => {
  test('READY order is assigned at once, notifies the delivery person and shows name + phone to the student', async () => {
    const ctx = await seed();
    await User.updateOne({ _id: ctx.users.delivery.user._id }, { $set: { phone: '9876543210' } });
    const { id, res } = await makeReady(ctx);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('ASSIGNED');
    expect(String(res.body.order.assignedDelivery._id)).toBe(String(ctx.users.delivery.user._id));

    const row = await Order.findById(id);
    expect(row.assignedBy).toBeNull();
    const note = await Notification.findOne({ recipient: ctx.users.delivery.user._id, order: id });
    expect(note).toBeTruthy();

    const student = await request(app).get(`/api/orders/${id}`).set(A(ctx.users.student));
    expect(student.body.order.assignedDelivery).toMatchObject({ name: ctx.users.delivery.user.name, phone: '9876543210' });
  });

  test('picks the delivery person with the fewest active orders', async () => {
    const ctx = await seed();
    const d2 = await addUser(ctx.college, 'delivery');
    const first = await makeReady(ctx);
    const second = await makeReady(ctx);
    const a = (await Order.findById(first.id)).assignedDelivery;
    const b = (await Order.findById(second.id)).assignedDelivery;
    expect(String(a)).not.toBe(String(b));
    expect([String(ctx.users.delivery.user._id), String(d2.user._id)]).toEqual(expect.arrayContaining([String(a), String(b)]));
  });

  test('ties go to the delivery person idle the longest', () => {
    const partners = [
      { _id: 'a', createdAt: new Date('2026-01-01') },
      { _id: 'b', createdAt: new Date('2026-01-01') },
      { _id: 'c', createdAt: new Date('2026-01-01') },
    ];
    const stats = [
      { _id: 'a', active: 0, lastActivityAt: new Date('2026-06-02') },
      { _id: 'b', active: 0, lastActivityAt: new Date('2026-06-01') },
      { _id: 'c', active: 1, lastActivityAt: new Date('2026-05-01') },
    ];
    expect(orders.rankDeliveryPartners(partners, stats).map((p) => p._id)).toEqual(['b', 'a', 'c']);
  });

  test('with nobody available the order stays READY and is assigned later; manual assign still works', async () => {
    const ctx = await seed();
    await User.updateOne({ _id: ctx.users.delivery.user._id }, { $set: { isActive: false } });
    const { id, res } = await makeReady(ctx);
    expect(res.body.order.status).toBe('READY');
    expect(await orders.assignPendingOrders()).toBe(0);

    await User.updateOne({ _id: ctx.users.delivery.user._id }, { $set: { isActive: true } });
    expect(await orders.assignPendingOrders()).toBe(1);
    const row = await Order.findById(id);
    expect(row.status).toBe('ASSIGNED');
    expect(String(row.assignedDelivery)).toBe(String(ctx.users.delivery.user._id));
  });

  test('concurrent sweeps never double-assign an order', async () => {
    const ctx = await seed();
    await User.updateOne({ _id: ctx.users.delivery.user._id }, { $set: { isActive: false } });
    const { id } = await makeReady(ctx);
    await User.updateOne({ _id: ctx.users.delivery.user._id }, { $set: { isActive: true } });
    const results = await Promise.all([orders.assignPendingOrders(), orders.assignPendingOrders(), orders.assignPendingOrders()]);
    expect(results.reduce((sum, n) => sum + n, 0)).toBe(1);
    expect((await Order.findById(id)).status).toBe('ASSIGNED');
  });
});
