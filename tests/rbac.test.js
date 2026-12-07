const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login, authHeader } = require('./helpers');
const { TENANT_ROLES } = require('../src/config/roles');

beforeAll(async () => {
  await dbSetup.connect();
});
afterEach(async () => {
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

describe('RBAC on tenant-owned resources', () => {
  test('student cannot create a notice', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { accessToken } = await login(email, password);

    const res = await request(app)
      .post('/api/notices')
      .set(authHeader(accessToken))
      .send({ title: 't', body: 'b' });
    expect(res.status).toBe(403);
  });

  test('teacher can create and update a notice but cannot delete it', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.TEACHER });
    const { accessToken } = await login(email, password);

    const create = await request(app)
      .post('/api/notices')
      .set(authHeader(accessToken))
      .send({ title: 't', body: 'b' });
    expect(create.status).toBe(201);

    const update = await request(app)
      .put(`/api/notices/${create.body.notice._id}`)
      .set(authHeader(accessToken))
      .send({ title: 'updated', body: 'b2' });
    expect(update.status).toBe(200);

    const del = await request(app)
      .delete(`/api/notices/${create.body.notice._id}`)
      .set(authHeader(accessToken));
    expect(del.status).toBe(403);
  });

  test('admin can delete a notice', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.ADMIN });
    const { accessToken } = await login(email, password);

    const create = await request(app)
      .post('/api/notices')
      .set(authHeader(accessToken))
      .send({ title: 't', body: 'b' });

    const del = await request(app)
      .delete(`/api/notices/${create.body.notice._id}`)
      .set(authHeader(accessToken));
    expect(del.status).toBe(200);
  });

  test('any role can read notices within their own college', async () => {
    const college = await createCollege();
    const admin = await createUserDirect({ college, role: TENANT_ROLES.ADMIN, email: 'a1@test.com' });
    const student = await createUserDirect({ college, role: TENANT_ROLES.STUDENT, email: 's1@test.com' });
    const adminTokens = await login(admin.email, admin.password);
    await request(app).post('/api/notices').set(authHeader(adminTokens.accessToken)).send({ title: 't', body: 'b' });

    const studentTokens = await login(student.email, student.password);
    const res = await request(app).get('/api/notices').set(authHeader(studentTokens.accessToken));
    expect(res.status).toBe(200);
    expect(res.body.notices.length).toBe(1);
  });
});

describe('RBAC + tenant isolation composed', () => {
  test('an admin role in College A cannot use that role to delete a College B notice', async () => {
    const collegeA = await createCollege({ code: 'RBACA' });
    const collegeB = await createCollege({ code: 'RBACB' });
    const adminA = await createUserDirect({ college: collegeA, role: TENANT_ROLES.ADMIN, email: 'radminA@test.com' });
    const adminB = await createUserDirect({ college: collegeB, role: TENANT_ROLES.ADMIN, email: 'radminB@test.com' });

    const tokensB = await login(adminB.email, adminB.password);
    const created = await request(app)
      .post('/api/notices')
      .set(authHeader(tokensB.accessToken))
      .send({ title: 'B secret', body: 'b' });

    const tokensA = await login(adminA.email, adminA.password);
    // adminA clears RBAC (role === 'admin' is allowed to delete notices)
    // but must still fail because the notice is not in their tenant.
    const del = await request(app)
      .delete(`/api/notices/${created.body.notice._id}`)
      .set(authHeader(tokensA.accessToken));
    expect(del.status).toBe(404);
  });

  test('unauthenticated requests are rejected before any RBAC/tenant check runs', async () => {
    const res = await request(app).get('/api/notices');
    expect(res.status).toBe(401);
  });
});
