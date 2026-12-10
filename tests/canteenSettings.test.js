const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege } = require('./helpers');
const User = require('../src/models/User');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (user) => authHeader(user.token);

describe('Canteen settings and push-token registration', () => {
  test('authenticated roles can read canteen status; only admin can update it', async () => {
    const { users } = await setupCollege();
    const initial = await request(app).get('/api/college/canteen-status').set(A(users.student));
    expect(initial.status).toBe(200);
    expect(initial.body.isOpen).toBe(true);

    const updated = await request(app).patch('/api/college/settings').set(A(users.admin)).send({
      canteenIsOpen: false,
      canteenOpeningTime: '09:15',
      canteenClosingTime: '17:45',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.canteenIsOpen).toBe(false);
    expect(updated.body.canteenOpeningTime).toBe('09:15');
    expect(updated.body.canteenClosingTime).toBe('17:45');

    const status = await request(app).get('/api/college/canteen-status').set(A(users.teacher));
    expect(status.body).toMatchObject({ isOpen: false, openingTime: '09:15', closingTime: '17:45' });
    expect((await request(app).patch('/api/college/settings').set(A(users.student)).send({ canteenIsOpen: true })).status).toBe(403);
    expect((await request(app).patch('/api/college/settings').set(A(users.admin)).send({ canteenOpeningTime: '9am' })).status).toBe(400);
  });

  test('push tokens can only be registered and removed by their authenticated owner', async () => {
    const { users } = await setupCollege();
    const token = `native-push-token-${'x'.repeat(40)}`;
    expect((await request(app).post('/api/auth/push-token').set(A(users.student)).send({ token })).status).toBe(200);
    const saved = await User.scopedFindById(users.student.user.college, users.student.user._id).select('+pushTokens');
    expect(saved.pushTokens).toContain(token);

    expect((await request(app).delete('/api/auth/push-token').set(A(users.student)).send({ token })).status).toBe(200);
    const removed = await User.scopedFindById(users.student.user.college, users.student.user._id).select('+pushTokens');
    expect(removed.pushTokens).not.toContain(token);
  });

  test('delivery staff can save and validate their contact number', async () => {
    const { users } = await setupCollege();

    const invalid = await request(app).patch('/api/auth/me')
      .set(A(users.delivery))
      .send({ name: 'Delivery Staff', phone: '1234567890' });
    expect(invalid.status).toBe(400);

    const saved = await request(app).patch('/api/auth/me')
      .set(A(users.delivery))
      .send({ name: 'Delivery Staff', phone: '9876543210' });
    expect(saved.status).toBe(200);
    expect(saved.body.user).toMatchObject({ name: 'Delivery Staff', phone: '9876543210' });

    const me = await request(app).get('/api/auth/me').set(A(users.delivery));
    expect(me.body.user.phone).toBe('9876543210');
  });
});
