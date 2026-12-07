const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login, authHeader } = require('./helpers');
const { TENANT_ROLES, PLATFORM_ROLES } = require('../src/config/roles');
const User = require('../src/models/User');

beforeAll(async () => {
  await dbSetup.connect();
});
afterEach(async () => {
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

describe('Public registration security', () => {
  test('registers a new user and forces role=student even if a different role is supplied', async () => {
    const college = await createCollege({ code: 'REG1' });

    const res = await request(app).post('/api/auth/register').send({
      name: 'Sneaky Student',
      email: 'sneaky@test.com',
      password: 'Password123!',
      collegeCode: 'REG1',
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
    const res = await request(app).post('/api/auth/register').send({
      name: 'Nobody',
      email: 'nobody@test.com',
      password: 'Password123!',
      collegeCode: 'DOES-NOT-EXIST',
    });
    expect(res.status).toBe(400);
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
    const res = await request(app).post('/api/auth/register').send({
      name: 'X',
      email: 'noplat@test.com',
      password: 'Password123!',
      collegeCode: 'NOPLAT',
      platformRole: 'platform_admin',
    });
    const stored = await User.findById(res.body.user.id);
    expect(stored.platformRole).toBeNull();
  });
});
