const dbSetup = require('./setup');
const {
  app, request, authHeader, setupCollege, addUser, createCategoryDirect, createFoodDirect, orderBody,
} = require('./helpers');
const Order = require('../src/models/Order');
const OrderStatusHistory = require('../src/models/OrderStatusHistory');
const Notification = require('../src/models/Notification');

beforeAll(() => dbSetup.connect());
afterEach(() => {
  jest.restoreAllMocks();
  return dbSetup.clearDatabase();
});
afterAll(() => dbSetup.closeDatabase());

const A = (user) => authHeader(user.token);
const KEY = 'retry-order-key-0001';

async function seed() {
  const ctx = await setupCollege();
  const category = await createCategoryDirect(ctx.college);
  const food = await createFoodDirect(ctx.college, category, { name: 'Sandwich', price: 50 });
  const body = orderBody([{ foodId: String(food._id), quantity: 1 }]);
  return { ...ctx, food, body };
}

function submit(user, body, key = KEY) {
  return request(app)
    .post('/api/orders')
    .set(A(user))
    .set('Idempotency-Key', key)
    .send(body);
}

describe('Order idempotency and transaction reliability', () => {
  test('CORS permits the idempotency header used by browser and mobile clients', async () => {
    const response = await request(app)
      .options('/api/orders')
      .set('Origin', 'http://localhost')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'authorization,content-type,idempotency-key');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-headers']).toMatch(/idempotency-key/i);
  });

  test('requires a valid idempotency key', async () => {
    const ctx = await seed();
    expect((await request(app).post('/api/orders').set(A(ctx.users.student)).send(ctx.body)).status).toBe(400);
    expect((await submit(ctx.users.student, ctx.body, 'bad key')).status).toBe(400);
  });

  test('concurrent retries with one key return one original order and one creation history row', async () => {
    const ctx = await seed();
    const [first, retry] = await Promise.all([
      submit(ctx.users.student, ctx.body),
      submit(ctx.users.student, ctx.body),
    ]);

    expect([first.status, retry.status]).toEqual([201, 201]);
    expect(first.body.order._id).toBe(retry.body.order._id);
    expect(await Order.countDocuments({ customer: ctx.users.student.user._id })).toBe(1);
    expect(await OrderStatusHistory.countDocuments({ order: first.body.order._id })).toBe(1);
  });

  test('a retry after a lost response returns the committed order, but a different payload is rejected', async () => {
    const ctx = await seed();
    const first = await submit(ctx.users.student, ctx.body);
    const retry = await submit(ctx.users.student, ctx.body);
    const changed = await submit(ctx.users.student, orderBody([{ foodId: String(ctx.food._id), quantity: 2 }]));

    expect(retry.status).toBe(201);
    expect(retry.body.order._id).toBe(first.body.order._id);
    expect(changed.status).toBe(409);
    expect(await Order.countDocuments({ customer: ctx.users.student.user._id })).toBe(1);
  });

  test('the key cannot be reused by a different authenticated user', async () => {
    const ctx = await seed();
    const otherStudent = await addUser(ctx.college, 'student');
    const first = await submit(ctx.users.student, ctx.body);
    const other = await submit(otherStudent, ctx.body);

    expect(first.status).toBe(201);
    expect(other.status).toBe(409);
    expect(other.body.order).toBeUndefined();
    expect(await Order.countDocuments({ college: ctx.college._id })).toBe(1);
  });

  test('a failed creation-history write rolls back both records', async () => {
    const ctx = await seed();
    jest.spyOn(OrderStatusHistory, 'scopedCreate').mockRejectedValueOnce(new Error('simulated history failure'));

    const response = await submit(ctx.users.student, ctx.body);

    expect(response.status).toBe(500);
    expect(response.body.message).toBe('Internal server error');
    expect(await Order.countDocuments({ college: ctx.college._id })).toBe(0);
    expect(await OrderStatusHistory.countDocuments({ college: ctx.college._id })).toBe(0);
  });

  test('a failed status-history write leaves the order status unchanged', async () => {
    const ctx = await seed();
    const created = await submit(ctx.users.student, ctx.body);
    jest.spyOn(OrderStatusHistory, 'scopedCreate').mockRejectedValueOnce(new Error('simulated history failure'));

    const response = await request(app)
      .post(`/api/canteen/orders/${created.body.order._id}/accept`)
      .set(A(ctx.users.canteen))
      .send({});

    expect(response.status).toBe(500);
    expect((await Order.findById(created.body.order._id)).status).toBe('PLACED');
    expect(await OrderStatusHistory.countDocuments({ order: created.body.order._id })).toBe(1);
  });

  test('notification failure does not fail a committed status change', async () => {
    const ctx = await seed();
    const created = await submit(ctx.users.student, ctx.body);
    jest.spyOn(Notification, 'scopedCreate').mockRejectedValue(new Error('simulated notification failure'));

    const response = await request(app)
      .post(`/api/canteen/orders/${created.body.order._id}/accept`)
      .set(A(ctx.users.canteen))
      .send({});

    expect(response.status).toBe(200);
    expect(response.body.order.status).toBe('ACCEPTED');
    expect(await OrderStatusHistory.countDocuments({ order: created.body.order._id })).toBe(2);
  });
});
