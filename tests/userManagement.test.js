const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege, createUserDirect, login } = require('./helpers');
const AdminAuditLog = require('../src/models/AdminAuditLog');
const User = require('../src/models/User');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (user) => authHeader(user.token);

describe('Tenant admin user management', () => {
  test('admin can list and view users across roles, with filters and tenant isolation', async () => {
    const ctx = await setupCollege();
    const list = await request(app).get('/api/users').set(A(ctx.users.admin));
    expect(list.status).toBe(200);
    expect(new Set(list.body.users.map((user) => user.role))).toEqual(new Set(['student', 'teacher', 'admin', 'canteen', 'delivery']));
    expect(list.body.pagination.total).toBe(5);

    const filtered = await request(app).get('/api/users?role=teacher&status=active').set(A(ctx.users.admin));
    expect(filtered.body.users).toHaveLength(1);
    expect(filtered.body.users[0].role).toBe('teacher');

    const details = await request(app).get(`/api/users/${ctx.users.student.user._id}`).set(A(ctx.users.admin));
    expect(details.status).toBe(200);
    expect(details.body.user).toMatchObject({ name: ctx.users.student.user.name, role: 'student', isActive: true });

    const otherCollege = await setupCollege();
    const crossTenant = await request(app).get(`/api/users/${otherCollege.users.student.user._id}`).set(A(ctx.users.admin));
    expect(crossTenant.status).toBe(404);
  });

  test('staff account creation writes an administrative audit event without recording credentials', async () => {
    const ctx = await setupCollege();
    const response = await request(app)
      .post('/api/auth/staff')
      .set(A(ctx.users.admin))
      .send({ name: 'New Canteen Staff', email: 'new.staff@example.test', password: 'SecurePass123', role: 'canteen' });

    expect(response.status).toBe(201);
    const audit = await AdminAuditLog.findOne({ target: response.body.user.id });
    expect(audit.action).toBe('USER_CREATED');
    expect(audit.changes.role).toEqual({ from: null, to: 'canteen' });
    expect(JSON.stringify(audit.changes)).not.toMatch(/password/i);
  });

  test('non-admin roles cannot list, view, update, or deactivate users', async () => {
    const ctx = await setupCollege();
    const url = `/api/users/${ctx.users.student.user._id}`;
    expect((await request(app).get('/api/users').set(A(ctx.users.student))).status).toBe(403);
    expect((await request(app).get(url).set(A(ctx.users.canteen))).status).toBe(403);
    expect((await request(app).patch(url).set(A(ctx.users.teacher)).send({ name: 'Changed Name' })).status).toBe(403);
    expect((await request(app).patch(`${url}/status`).set(A(ctx.users.delivery)).send({ isActive: false })).status).toBe(403);
  });

  test('admin can update permitted details and role, while privileged fields are rejected and self-role changes are denied', async () => {
    const ctx = await setupCollege();
    const studentId = String(ctx.users.student.user._id);
    const update = await request(app)
      .patch(`/api/users/${studentId}`)
      .set(A(ctx.users.admin))
      .send({ name: 'Updated Student', email: 'updated.student@example.test', role: 'teacher' });
    expect(update.status).toBe(200);
    expect(update.body.user).toMatchObject({ name: 'Updated Student', email: 'updated.student@example.test', role: 'teacher' });

    const audit = await AdminAuditLog.findOne({ target: studentId, actor: ctx.users.admin.user._id });
    expect(audit.action).toBe('USER_UPDATED');
    expect(audit.changes.role).toEqual({ from: 'student', to: 'teacher' });
    expect(audit.changes.email).toEqual({ from: ctx.users.student.user.email, to: 'updated.student@example.test' });
    const auditApi = await request(app).get(`/api/users/${studentId}/audit`).set(A(ctx.users.admin));
    expect(auditApi.status).toBe(200);
    expect(auditApi.body.entries[0]).toMatchObject({
      action: 'USER_UPDATED',
      actor: { id: String(ctx.users.admin.user._id) },
    });

    const selfRole = await request(app)
      .patch(`/api/users/${ctx.users.admin.user._id}`)
      .set(A(ctx.users.admin))
      .send({ role: 'student' });
    expect(selfRole.status).toBe(403);
    expect((await User.findById(ctx.users.admin.user._id)).role).toBe('admin');

    const privilege = await request(app)
      .patch(`/api/users/${studentId}`)
      .set(A(ctx.users.admin))
      .send({ platformRole: 'platform_admin' });
    expect(privilege.status).toBe(400);
  });

  test('admin can activate and deactivate accounts; every change is audited', async () => {
    const ctx = await setupCollege();
    const targetId = String(ctx.users.student.user._id);
    const deactivate = await request(app).patch(`/api/users/${targetId}/status`).set(A(ctx.users.admin)).send({ isActive: false });
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.user.isActive).toBe(false);
    expect((await AdminAuditLog.findOne({ target: targetId })).action).toBe('USER_DEACTIVATED');

    const activate = await request(app).patch(`/api/users/${targetId}/status`).set(A(ctx.users.admin)).send({ isActive: true });
    expect(activate.status).toBe(200);
    expect(activate.body.user.isActive).toBe(true);
    expect(await AdminAuditLog.countDocuments({ target: targetId })).toBe(2);
  });

  test('tenant admins cannot change platform administrator accounts', async () => {
    const ctx = await setupCollege();
    const platformAdmin = await createUserDirect({
      college: ctx.college,
      role: 'admin',
      platformRole: 'platform_admin',
    });
    const response = await request(app)
      .patch(`/api/users/${platformAdmin.user._id}/status`)
      .set(A(ctx.users.admin))
      .send({ isActive: false });

    expect(response.status).toBe(403);
    expect((await User.findById(platformAdmin.user._id)).isActive).toBe(true);
  });

  test('cannot deactivate or demote the last active admin', async () => {
    const ctx = await setupCollege();
    const targetId = String(ctx.users.admin.user._id);
    const deactivate = await request(app).patch(`/api/users/${targetId}/status`).set(A(ctx.users.admin)).send({ isActive: false });
    const demote = await request(app).patch(`/api/users/${targetId}`).set(A(ctx.users.admin)).send({ role: 'teacher' });

    expect(deactivate.status).toBe(409);
    expect(demote.status).toBe(403);
    expect(await User.countDocuments({ college: ctx.college._id, role: 'admin', isActive: true })).toBe(1);
    expect(await AdminAuditLog.countDocuments({ target: targetId })).toBe(0);
  });

  test('concurrent admin status changes cannot deactivate the final active admin', async () => {
    const ctx = await setupCollege();
    const secondAdmin = await createUserDirect({ college: ctx.college, role: 'admin' });
    const firstAdminId = String(ctx.users.admin.user._id);
    const secondAdminId = String(secondAdmin.user._id);

    const results = await Promise.all([
      request(app).patch(`/api/users/${firstAdminId}/status`).set(A(ctx.users.admin)).send({ isActive: false }),
      request(app).patch(`/api/users/${secondAdminId}/status`).set(A(ctx.users.admin)).send({ isActive: false }),
    ]);

    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(await User.countDocuments({ college: ctx.college._id, role: 'admin', isActive: true })).toBe(1);
  });

  test('deactivated accounts cannot authenticate or continue using protected endpoints', async () => {
    const ctx = await setupCollege();
    const student = ctx.users.student;
    const tokens = await login(student.email, student.password);
    const id = String(student.user._id);
    const deactivate = await request(app).patch(`/api/users/${id}/status`).set(A(ctx.users.admin)).send({ isActive: false });
    expect(deactivate.status).toBe(200);
    expect((await request(app).get('/api/users').set(A(student))).status).toBe(401);
    expect((await login(student.email, student.password)).success).toBe(false);
    expect((await request(app).post('/api/auth/refresh').send({ refreshToken: tokens.refreshToken })).status).toBe(401);
  });
});
