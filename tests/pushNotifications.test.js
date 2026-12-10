jest.mock('../src/services/firebaseIdentity', () => ({
  ...jest.requireActual('../src/services/firebaseIdentity'),
  getFirebaseMessaging: jest.fn(),
}));

const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege, createCategoryDirect, createFoodDirect, unique } = require('./helpers');
const User = require('../src/models/User');
const { getFirebaseMessaging } = require('../src/services/firebaseIdentity');

beforeAll(() => dbSetup.connect());
beforeEach(() => {
  getFirebaseMessaging.mockReturnValue({
    sendEachForMulticast: jest.fn(async ({ tokens }) => ({
      responses: tokens.map((token) => (
        token.endsWith('-invalid')
          ? { success: false, error: { code: 'messaging/registration-token-not-registered' } }
          : { success: true }
      )),
    })),
  });
});
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (user) => authHeader(user.token);

describe('Firebase Cloud Messaging order notifications', () => {
  test('sends status updates to students, assignment alerts to delivery staff, and prunes invalid tokens', async () => {
    const { college, users } = await setupCollege();
    const studentToken = `student-token-${unique('valid')}`;
    const invalidToken = `student-token-${unique('invalid')}-invalid`;
    const deliveryToken = `delivery-token-${unique('valid')}`;
    await User.findByIdAndUpdate(users.student.user._id, { $addToSet: { pushTokens: { $each: [studentToken, invalidToken] } } });
    await User.findByIdAndUpdate(users.delivery.user._id, { $addToSet: { pushTokens: deliveryToken } });

    const category = await createCategoryDirect(college);
    const food = await createFoodDirect(college, category);
    const placed = await request(app).post('/api/orders')
      .set(A(users.student))
      .set('Idempotency-Key', unique('push-order'))
      .send({ items: [{ foodId: String(food._id), quantity: 1 }], location: { name: 'Lab 1' } });
    const id = placed.body.order._id;

    await request(app).post(`/api/canteen/orders/${id}/accept`).set(A(users.canteen)).send({});
    const messaging = getFirebaseMessaging.mock.results[0].value;
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith(expect.objectContaining({
      tokens: [studentToken, invalidToken],
      notification: expect.objectContaining({ title: 'Order accepted' }),
      data: expect.objectContaining({ orderId: String(id), role: 'student' }),
    }));
    const student = await User.findById(users.student.user._id).select('+pushTokens');
    expect(student.pushTokens).toEqual([studentToken]);

    await request(app).post(`/api/canteen/orders/${id}/preparing`).set(A(users.canteen)).send({});
    await request(app).post(`/api/canteen/orders/${id}/ready`).set(A(users.canteen)).send({});
    await request(app).post(`/api/orders/${id}/assign`).set(A(users.canteen)).send({ deliveryPersonId: String(users.delivery.user._id) });

    const assignmentCall = messaging.sendEachForMulticast.mock.calls.find(([message]) => (
      message.data.notificationType === 'DELIVERY_ASSIGNED' && message.data.role === 'delivery'
    ));
    expect(assignmentCall[0]).toMatchObject({
      tokens: [deliveryToken],
      notification: { title: 'New delivery assigned' },
      data: { orderId: String(id), role: 'delivery' },
    });
  });
});
