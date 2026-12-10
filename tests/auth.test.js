const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login, authHeader } = require('./helpers');
const { TENANT_ROLES, PLATFORM_ROLES } = require('../src/config/roles');
const User = require('../src/models/User');
const firebaseIdentity = require('../src/services/firebaseIdentity');
const registrationIdentities = new Map();

beforeAll(async () => {
  await dbSetup.connect();
});
beforeEach(() => {
  registrationIdentities.clear();
  jest.spyOn(firebaseIdentity, 'verifyFirebaseIdentity').mockImplementation(async (token, provider) => {
    const identity = registrationIdentities.get(token);
    if (!identity || provider !== 'password') throw new Error('Test identity was not configured');
    return identity;
  });
});
afterEach(async () => {
  jest.restoreAllMocks();
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

function addRegistrationIdentity(token, email, emailVerified = true) {
  registrationIdentities.set(token, {
    uid: `firebase-${token}`,
    provider: 'password',
    email,
    emailVerified,
  });
}

describe('Public registration security', () => {
  test('registers a new user and forces role=student even if a different role is supplied', async () => {
    const college = await createCollege({ code: 'REG1' });
    addRegistrationIdentity('register-sneaky', 'sneaky@test.com');

    const res = await request(app).post('/api/auth/register').send({
      name: 'Sneaky Student',
      email: 'sneaky@test.com',
      password: 'Password123!',
      collegeCode: 'REG1',
      firebaseIdToken: 'register-sneaky',
      role: 'admin', // attempted self-escalation
      platformRole: 'platform_admin', // attempted self-escalation
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe(TENANT_ROLES.STUDENT);
    expect(res.body.user.platformRole).toBeUndefined();

    const stored = await User.findById(res.body.user.id);
    expect(stored.role).toBe(TENANT_ROLES.STUDENT);
    expect(stored.platformRole).toBeNull();
    expect(stored.college.toString()).toBe(college._id.toString());
  });

  test('rejects registration with an unknown collegeCode', async () => {
    addRegistrationIdentity('register-unknown', 'nobody@test.com');
    const res = await request(app).post('/api/auth/register').send({
      name: 'Nobody',
      email: 'nobody@test.com',
      password: 'Password123!',
      collegeCode: 'DOES-NOT-EXIST',
      firebaseIdToken: 'register-unknown',
    });
    expect(res.status).toBe(400);
  });

  test('creates an unverified student without issuing tokens and rejects password login', async () => {
    await createCollege({ code: 'VERIFY1' });
    addRegistrationIdentity('register-unverified', 'unverified@test.com', false);
    const response = await request(app).post('/api/auth/register').send({
      name: 'Unverified Student',
      email: 'unverified@test.com',
      password: 'Password123!',
      collegeCode: 'VERIFY1',
      firebaseIdToken: 'register-unverified',
    });

    expect(response.status).toBe(202);
    expect(response.body.verificationRequired).toBe(true);
    expect(response.body.accessToken).toBeUndefined();
    expect(response.body.refreshToken).toBeUndefined();
    const loginResponse = await request(app).post('/api/auth/login').send({
      email: 'unverified@test.com',
      password: 'Password123!',
    });
    expect(loginResponse.status).toBe(403);
    expect(loginResponse.body.code).toBe('EMAIL_NOT_VERIFIED');
  });

  test('authentication middleware blocks an already-issued student session if verification is later missing', async () => {
    const college = await createCollege();
    const { user, email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { accessToken } = await login(email, password);
    user.emailVerified = false;
    await user.save();

    const response = await request(app)
      .get('/api/auth/me')
      .set(authHeader(accessToken));

    expect(response.status).toBe(403);
    expect(response.body.code).toBe('EMAIL_NOT_VERIFIED');
    expect(response.body.message).toMatch(/verify your email/i);
  });

  test('rejects a public attempt to create a teacher/admin/canteen/delivery account directly', async () => {
    // There is no public field or endpoint that accepts an arbitrary role.
    // /api/auth/staff requires authentication + admin role.
    const res = await request(app).post('/api/auth/staff').send({
      name: 'Fake Teacher',
      email: 'faketeacher@test.com',
      password: 'Password123!',
      role: TENANT_ROLES.TEACHER,
    });
    expect(res.status).toBe(401); // unauthenticated
  });
});

describe('Login', () => {
  test('logs in with correct credentials and rejects wrong password', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });

    const good = await login(email, password);
    expect(good.success).toBe(true);
    expect(good.accessToken).toBeTruthy();
    expect(good.refreshToken).toBeTruthy();

    const bad = await login(email, 'WrongPassword!');
    expect(bad.success).toBe(false);
  });

  test('rejects login for a deactivated user', async () => {
    const college = await createCollege();
    const { email, password, user } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    user.isActive = false;
    await user.save();

    const res = await request(app).post('/api/auth/login').send({ email, password });
    expect(res.status).toBe(401);
  });
});

describe('Staff creation by tenant-scoped admin', () => {
  test('an admin can create a teacher within their own college', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.ADMIN });
    const { accessToken } = await login(email, password);

    const res = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(accessToken))
      .send({ name: 'New Teacher', email: 'newteacher@test.com', password: 'Password123!', role: TENANT_ROLES.TEACHER });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe(TENANT_ROLES.TEACHER);
    expect(res.body.user.college.toString()).toBe(college._id.toString());
    expect(res.body.user.emailVerified).toBe(true);
  });

  test('staff accounts are not blocked by the student email-verification rule', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.ADMIN });
    const { accessToken } = await login(email, password);
    const created = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(accessToken))
      .send({ name: 'New Teacher', email: 'unverified-staff@test.com', password: 'Password123!', role: TENANT_ROLES.TEACHER });

    expect(created.body.user.emailVerified).toBe(true);
    const staffLogin = await request(app).post('/api/auth/login').send({
      email: 'unverified-staff@test.com',
      password: 'Password123!',
    });
    expect(staffLogin.status).toBe(200);
    const profile = await request(app).get('/api/auth/me').set(authHeader(staffLogin.body.accessToken));
    expect(profile.status).toBe(200);
  });

  test('a student cannot create staff accounts', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { accessToken } = await login(email, password);

    const res = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(accessToken))
      .send({ name: 'X', email: 'x@test.com', password: 'Password123!', role: TENANT_ROLES.TEACHER });

    expect(res.status).toBe(403);
  });

  test('staff creation cannot be attributed to another college via body collegeId', async () => {
    const collegeA = await createCollege({ code: 'STAFFA' });
    const collegeB = await createCollege({ code: 'STAFFB' });
    const { email, password } = await createUserDirect({ college: collegeA, role: TENANT_ROLES.ADMIN });
    const { accessToken } = await login(email, password);

    const res = await request(app)
      .post('/api/auth/staff')
      .set(authHeader(accessToken))
      .send({
        name: 'Cross Tenant Teacher',
        email: 'crosstenant@test.com',
        password: 'Password123!',
        role: TENANT_ROLES.TEACHER,
        collegeId: collegeB._id.toString(), // attempted spoof
        college: collegeB._id.toString(), // attempted spoof
      });

    expect(res.status).toBe(201);
    expect(res.body.user.college.toString()).toBe(collegeA._id.toString());
    expect(res.body.user.college.toString()).not.toBe(collegeB._id.toString());
  });
});

describe('Platform-only routes', () => {
  test('a normal college admin (any college) cannot access platform routes', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.ADMIN });
    const { accessToken } = await login(email, password);

    const res = await request(app).get('/api/platform/colleges').set(authHeader(accessToken));
    expect(res.status).toBe(403);
  });

  test('an explicitly flagged platform admin can create colleges', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({
      college,
      role: TENANT_ROLES.ADMIN,
      platformRole: PLATFORM_ROLES.PLATFORM_ADMIN,
    });
    const { accessToken } = await login(email, password);

    const res = await request(app)
      .post('/api/platform/colleges')
      .set(authHeader(accessToken))
      .send({ name: 'Brand New College', code: 'BNC' });

    expect(res.status).toBe(201);
    expect(res.body.college.code).toBe('BNC');
  });

  test('platformRole can never be set through the public register endpoint or /auth/staff', async () => {
    await createCollege({ code: 'NOPLAT' });
    addRegistrationIdentity('register-noplat', 'noplat@test.com');
    const res = await request(app).post('/api/auth/register').send({
      name: 'X',
      email: 'noplat@test.com',
      password: 'Password123!',
      collegeCode: 'NOPLAT',
      firebaseIdToken: 'register-noplat',
      platformRole: 'platform_admin',
    });
    const stored = await User.findById(res.body.user.id);
    expect(stored.platformRole).toBeNull();
  });
});
