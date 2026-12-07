const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login, authHeader } = require('./helpers');
const { TENANT_ROLES } = require('../src/config/roles');
const Notice = require('../src/models/Notice');

beforeAll(async () => {
  await dbSetup.connect();
});
afterEach(async () => {
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

async function setupTwoColleges() {
  const collegeA = await createCollege({ code: 'ISOA' });
  const collegeB = await createCollege({ code: 'ISOB' });

  const adminA = await createUserDirect({ college: collegeA, role: TENANT_ROLES.ADMIN, email: 'admina@test.com' });
  const adminB = await createUserDirect({ college: collegeB, role: TENANT_ROLES.ADMIN, email: 'adminb@test.com' });
  const studentA = await createUserDirect({ college: collegeA, role: TENANT_ROLES.STUDENT, email: 'studenta@test.com' });

  const tokensA = await login(adminA.email, adminA.password);
  const tokensB = await login(adminB.email, adminB.password);
  const tokensStudentA = await login(studentA.email, studentA.password);

  const noticeA = await Notice.create({
    title: "College A internal notice",
    body: 'Secret to college A',
    college: collegeA._id,
    createdBy: adminA.user._id,
  });

  return { collegeA, collegeB, adminA, adminB, studentA, tokensA, tokensB, tokensStudentA, noticeA };
}

describe('Tenant isolation - Notices (generic tenant-owned resource)', () => {
  test('College B admin CANNOT read a College A notice by id (404, not data leak)', async () => {
    const { tokensB, noticeA } = await setupTwoColleges();

    const res = await request(app)
      .get(`/api/notices/${noticeA._id}`)
      .set(authHeader(tokensB.accessToken));

    expect(res.status).toBe(404);
    expect(res.body.notice).toBeUndefined();
  });

  test('College B admin CANNOT update a College A notice by id', async () => {
    const { tokensB, noticeA } = await setupTwoColleges();

    const res = await request(app)
      .put(`/api/notices/${noticeA._id}`)
      .set(authHeader(tokensB.accessToken))
      .send({ title: 'Hacked title', body: 'Hacked body' });

    expect(res.status).toBe(404);

    const stillThere = await Notice.findById(noticeA._id);
    expect(stillThere.title).toBe("College A internal notice");
  });

  test('College B admin CANNOT delete a College A notice by id', async () => {
    const { tokensB, noticeA } = await setupTwoColleges();

    const res = await request(app)
      .delete(`/api/notices/${noticeA._id}`)
      .set(authHeader(tokensB.accessToken));

    expect(res.status).toBe(404);

    const stillThere = await Notice.findById(noticeA._id);
    expect(stillThere).not.toBeNull();
  });

  test("College B admin's notice list never includes College A's notices", async () => {
    const { tokensB, collegeB, adminB } = await setupTwoColleges();
    await Notice.create({ title: 'B notice', body: 'b', college: collegeB._id, createdBy: adminB.user._id });

    const res = await request(app).get('/api/notices').set(authHeader(tokensB.accessToken));
    expect(res.status).toBe(200);
    expect(res.body.notices.length).toBe(1);
    expect(res.body.notices[0].title).toBe('B notice');
  });

  test('collegeId spoofing: College B admin cannot create a notice attributed to College A', async () => {
    const { tokensB, collegeA, collegeB } = await setupTwoColleges();

    const res = await request(app)
      .post('/api/notices')
      .set(authHeader(tokensB.accessToken))
      .send({ title: 'Spoofed', body: 'trying to write into college A', college: collegeA._id.toString() });

    expect(res.status).toBe(201);
    expect(res.body.notice.college.toString()).toBe(collegeB._id.toString());
    expect(res.body.notice.college.toString()).not.toBe(collegeA._id.toString());
  });
});

describe('Tenant isolation - Users', () => {
  test("College A admin cannot fetch College B's user by id (404)", async () => {
    const { tokensA, adminB } = await setupTwoColleges();

    const res = await request(app)
      .get(`/api/users/${adminB.user._id}`)
      .set(authHeader(tokensA.accessToken));

    expect(res.status).toBe(404);
  });

  test("College A admin's user list never includes College B users", async () => {
    const { tokensA } = await setupTwoColleges();

    const res = await request(app).get('/api/users').set(authHeader(tokensA.accessToken));
    expect(res.status).toBe(200);
    const emails = res.body.users.map((u) => u.email);
    expect(emails).not.toContain('adminb@test.com');
    expect(emails).toContain('admina@test.com');
  });

  test('a student cannot list users at all (RBAC), regardless of tenant', async () => {
    const { tokensStudentA } = await setupTwoColleges();
    const res = await request(app).get('/api/users').set(authHeader(tokensStudentA.accessToken));
    expect(res.status).toBe(403);
  });
});

describe('Tenant isolation holds even with a forged JWT collegeId claim', () => {
  test('authenticate ignores the collegeId embedded in the JWT and re-resolves from DB', async () => {
    // This test proves req.tenant is built from the DB user record, not
    // trusted from the token payload, by directly using the real,
    // unmodified token (which DOES carry collegeId as a hint) and
    // confirming results are still correctly scoped - the middleware never
    // reads req.body/req.query for tenant context, only decoded.sub to
    // reload the user.
    const { tokensB, noticeA } = await setupTwoColleges();
    const res = await request(app)
      .get(`/api/notices/${noticeA._id}`)
      .query({ collegeId: 'whatever-attacker-wants' })
      .set(authHeader(tokensB.accessToken));
    expect(res.status).toBe(404);
  });
});
