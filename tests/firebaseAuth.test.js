const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login, authHeader } = require('./helpers');
const { TENANT_ROLES } = require('../src/config/roles');
const firebaseIdentity = require('../src/services/firebaseIdentity');
const User = require('../src/models/User');

const identities = new Map();

beforeAll(async () => {
  await dbSetup.connect();
});
afterEach(async () => {
  identities.clear();
  jest.restoreAllMocks();
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

beforeEach(() => {
  jest.spyOn(firebaseIdentity, 'verifyFirebaseIdentity').mockImplementation(async (idToken, provider) => {
    const identity = identities.get(idToken);
    if (!identity || identity.provider !== provider) throw new Error('Test identity was not configured');
    return identity;
  });
});

function setIdentity(token, provider, extra = {}) {
  identities.set(token, {
    uid: `firebase-${token}`,
    provider,
    ...(provider === 'google' ? { email: `${token}@gmail.test` } : { phoneNumber: '+919876543210' }),
    ...extra,
  });
}

describe('Firebase provider login', () => {
  test.each(Object.values(TENANT_ROLES))('uses the stored %s role, never a request role', async (role) => {
    const college = await createCollege();
    const { user } = await createUserDirect({ college, role });
    const token = `token-${role}`;
    setIdentity(token, 'google');
    user.firebaseAuth = [{ uid: `firebase-${token}`, providers: ['google'] }];
    await user.save();

    const response = await request(app)
      .post('/api/auth/firebase/login')
      .send({ provider: 'google', idToken: token, role: 'admin' });

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe(role);
    expect(response.body.accessToken).toBeTruthy();
    expect(response.body.refreshToken).toBeTruthy();
    expect(response.body.user.firebaseAuth).toBeUndefined();
  });

  test('allows a previously linked, verified phone identity to log in with the stored role', async () => {
    const college = await createCollege();
    const { user } = await createUserDirect({ college, role: TENANT_ROLES.TEACHER });
    user.firebaseAuth = [{
      uid: 'linked-phone-uid',
      providers: ['phone'],
      phoneNumber: '+919811122233',
    }];
    await user.save();
    setIdentity('linked-phone-token', 'phone', {
      uid: 'linked-phone-uid',
      phoneNumber: '+919811122233',
    });

    const response = await request(app)
      .post('/api/auth/firebase/login')
      .send({ provider: 'phone', idToken: 'linked-phone-token', role: 'admin' });

    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe(TENANT_ROLES.TEACHER);
    expect(response.body.accessToken).toBeTruthy();
    expect(response.body.refreshToken).toBeTruthy();
  });

  test('does not create ESTIA accounts for valid but unlinked identities', async () => {
    setIdentity('unlinked', 'phone', { uid: 'not-linked', phoneNumber: '+919811122233' });
    const existingUsers = await User.countDocuments();

    const response = await request(app)
      .post('/api/auth/firebase/login')
      .send({ provider: 'phone', idToken: 'unlinked' });

    expect(response.status).toBe(401);
    expect(await User.countDocuments()).toBe(existingUsers);
  });

  test('requires the requested provider to be linked to the Firebase identity', async () => {
    const college = await createCollege();
    const { user } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    user.firebaseAuth = [{ uid: 'same-firebase-uid', providers: ['phone'], phoneNumber: '+919811122233' }];
    await user.save();
    setIdentity('wrong-method', 'google', { uid: 'same-firebase-uid', email: user.email });

    const response = await request(app)
      .post('/api/auth/firebase/login')
      .send({ provider: 'google', idToken: 'wrong-method' });

    expect(response.status).toBe(401);
  });

  test('rejects login for a deactivated account', async () => {
    const college = await createCollege();
    const { user } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    user.firebaseAuth = [{ uid: 'inactive-firebase-uid', providers: ['phone'], phoneNumber: '+919811122233' }];
    user.isActive = false;
    await user.save();
    setIdentity('inactive-token', 'phone', { uid: 'inactive-firebase-uid', phoneNumber: '+919811122233' });

    const response = await request(app)
      .post('/api/auth/firebase/login')
      .send({ provider: 'phone', idToken: 'inactive-token' });

    expect(response.status).toBe(401);
  });
});

describe('Firebase provider linking', () => {
  test('requires an authenticated ESTIA account', async () => {
    setIdentity('link-without-session', 'google');

    const response = await request(app)
      .post('/api/auth/firebase/link')
      .send({ provider: 'google', idToken: 'link-without-session' });

    expect(response.status).toBe(401);
  });

  test('links a verified Google identity to the signed-in account without changing its role', async () => {
    const college = await createCollege();
    const { user, email, password } = await createUserDirect({ college, role: TENANT_ROLES.TEACHER });
    const { accessToken } = await login(email, password);
    setIdentity('google-link', 'google', { uid: 'google-uid', email });

    const response = await request(app)
      .post('/api/auth/firebase/link')
      .set(authHeader(accessToken))
      .send({ provider: 'google', idToken: 'google-link', role: 'admin' });

    expect(response.status).toBe(200);
    expect(response.body.methods).toEqual({ phone: false, google: true });
    const updated = await User.findById(user._id).select('+firebaseAuth');
    expect(updated.role).toBe(TENANT_ROLES.TEACHER);
    expect(updated.firebaseAuth.map((entry) => ({
      uid: entry.uid,
      providers: [...entry.providers],
    }))).toEqual([{ uid: 'google-uid', providers: ['google'] }]);
  });

  test('allows a retry of the same link and reports linked methods without exposing UIDs', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { accessToken } = await login(email, password);
    setIdentity('phone-link', 'phone', { uid: 'phone-uid', phoneNumber: '+919811122233' });
    const body = { provider: 'phone', idToken: 'phone-link' };

    const first = await request(app).post('/api/auth/firebase/link').set(authHeader(accessToken)).send(body);
    const retry = await request(app).post('/api/auth/firebase/link').set(authHeader(accessToken)).send(body);
    const methods = await request(app).get('/api/auth/firebase/methods').set(authHeader(accessToken));

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(methods.body.methods).toEqual({ phone: true, google: false });
    expect(JSON.stringify(methods.body)).not.toContain('phone-uid');
  });

  test('prevents an identity already linked to another account from being reused', async () => {
    const college = await createCollege();
    const owner = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    owner.user.firebaseAuth = [{ uid: 'owned-uid', providers: ['google'] }];
    await owner.user.save();
    const other = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { accessToken } = await login(other.email, other.password);
    setIdentity('duplicate-link', 'google', { uid: 'owned-uid', email: other.email });

    const response = await request(app)
      .post('/api/auth/firebase/link')
      .set(authHeader(accessToken))
      .send({ provider: 'google', idToken: 'duplicate-link' });

    expect(response.status).toBe(409);
  });

  test('does not link a Google identity whose verified email belongs to another ESTIA account', async () => {
    const college = await createCollege();
    const owner = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const other = await createUserDirect({ college, role: TENANT_ROLES.TEACHER });
    const { accessToken } = await login(owner.email, owner.password);
    setIdentity('email-collision', 'google', { uid: 'new-google-uid', email: other.email });

    const response = await request(app)
      .post('/api/auth/firebase/link')
      .set(authHeader(accessToken))
      .send({ provider: 'google', idToken: 'email-collision' });

    expect(response.status).toBe(409);
  });

  test('protects the unique Firebase identity index across accounts', async () => {
    const college = await createCollege();
    const first = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const second = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    first.user.firebaseAuth = [{ uid: 'globally-unique-uid', providers: ['phone'] }];
    await first.user.save();
    second.user.firebaseAuth = [{ uid: 'globally-unique-uid', providers: ['google'] }];

    await expect(second.user.save()).rejects.toMatchObject({ code: 11000 });
  });
});
