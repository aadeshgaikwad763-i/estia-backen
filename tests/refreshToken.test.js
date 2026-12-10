const dbSetup = require('./setup');
const { app, request, createCollege, createUserDirect, login } = require('./helpers');
const { TENANT_ROLES } = require('../src/config/roles');
const RefreshTokenModel = require('../src/models/RefreshToken');
const { hashToken } = require('../src/utils/tokens');
const firebaseIdentity = require('../src/services/firebaseIdentity');

beforeAll(async () => {
  await dbSetup.connect();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await dbSetup.clearDatabase();
});
afterAll(async () => {
  await dbSetup.closeDatabase();
});

describe('Refresh token storage', () => {
  test('the raw refresh token is never stored in the database', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { refreshToken } = await login(email, password);

    const docs = await RefreshTokenModel.find();
    expect(docs.length).toBe(1);

    // Field literally cannot contain the raw token.
    expect(docs[0].tokenHash).not.toBe(refreshToken);
    // It must be exactly a sha256 hex digest (64 hex chars).
    expect(docs[0].tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(docs[0].tokenHash).toBe(hashToken(refreshToken));

    // Sanity: nowhere in the raw document (stringified) does the raw token appear.
    expect(JSON.stringify(docs[0])).not.toContain(refreshToken);
  });
});

describe('Refresh token rotation', () => {
  test('using a refresh token issues a new pair and invalidates the old one', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { refreshToken: first } = await login(email, password);

    const r1 = await request(app).post('/api/auth/refresh').send({ refreshToken: first });
    expect(r1.status).toBe(200);
    const second = r1.body.refreshToken;
    expect(second).not.toBe(first);

    // The old (already-rotated) token cannot be used again.
    const reuse = await request(app).post('/api/auth/refresh').send({ refreshToken: first });
    expect(reuse.status).toBe(401);
  });

  test('reuse of a rotated token revokes the whole family, invalidating even the newest token', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { refreshToken: first } = await login(email, password);

    const r1 = await request(app).post('/api/auth/refresh').send({ refreshToken: first });
    const second = r1.body.refreshToken;

    // Attacker replays the stolen, already-rotated `first` token.
    await request(app).post('/api/auth/refresh').send({ refreshToken: first });

    // Legitimate holder of `second` is now also locked out - the family
    // was revoked as a precaution against token theft.
    const r2 = await request(app).post('/api/auth/refresh').send({ refreshToken: second });
    expect(r2.status).toBe(401);
  });

  test('logout revokes the refresh token so it cannot be used again', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { refreshToken } = await login(email, password);

    const out = await request(app).post('/api/auth/logout').send({ refreshToken });
    expect(out.status).toBe(200);

    const attempt = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(attempt.status).toBe(401);
  });

  test('an invalid/garbage refresh token is rejected', async () => {
    const res = await request(app).post('/api/auth/refresh').send({ refreshToken: 'not-a-real-token' });
    expect(res.status).toBe(401);
  });
});

describe('Refresh token concurrency (atomic rotation)', () => {
  test('two simultaneous refreshes with the SAME token: exactly one succeeds, never two forked sessions', async () => {
    const college = await createCollege();
    const { email, password } = await createUserDirect({ college, role: TENANT_ROLES.STUDENT });
    const { refreshToken } = await login(email, password);

    const results = await Promise.all([
      request(app).post('/api/auth/refresh').send({ refreshToken }),
      request(app).post('/api/auth/refresh').send({ refreshToken }),
      request(app).post('/api/auth/refresh').send({ refreshToken }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 401, 401]);

    // Exactly ONE replacement token was minted for the family (plus the original).
    expect(await RefreshTokenModel.countDocuments()).toBe(2);
  });

  test('malformed refresh payloads are 400/401, never 500', async () => {
    for (const body of [{}, { refreshToken: 123 }, { refreshToken: { $ne: null } }, { refreshToken: ['a'] }, { refreshToken: '' }]) {
      const res = await request(app).post('/api/auth/refresh').send(body);
      expect([400, 401]).toContain(res.status);
    }
  });
});

describe('Auth input validation', () => {
  test('non-string / malformed credentials are rejected with 400 instead of crashing', async () => {
    const college = await createCollege({ code: 'VALID1' });
    const bad = [
      { name: 'A', email: 'not-an-email', password: 'Password123!', collegeCode: 'VALID1' },
      { name: 'A', email: 'a@test.com', password: 12345678, collegeCode: 'VALID1' },
      { name: 'A', email: 'a@test.com', password: 'short', collegeCode: 'VALID1' },
      { name: { $gt: '' }, email: 'a@test.com', password: 'Password123!', collegeCode: 'VALID1' },
      { name: 'A', email: 'a@test.com', password: 'Password123!', collegeCode: ['VALID1'] },
    ];
    for (const body of bad) {
      expect((await request(app).post('/api/auth/register').send(body)).status).toBe(400);
    }
    expect((await request(app).post('/api/auth/login').send({ email: { $ne: null }, password: { $ne: null } })).status).toBe(400);
    expect(college.code).toBe('VALID1');
  });

  test('invalid JSON body -> 400 JSON error, unknown route -> 404 JSON', async () => {
    const res = await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    const nf = await request(app).get('/api/nope');
    expect(nf.status).toBe(404);
  });

  test('duplicate email -> 409', async () => {
    const college = await createCollege({ code: 'DUPE1' });
    jest.spyOn(firebaseIdentity, 'verifyFirebaseIdentity').mockResolvedValue({
      uid: 'dupe-firebase-uid',
      provider: 'password',
      email: 'dupe@test.com',
      emailVerified: true,
    });
    const body = {
      name: 'A',
      email: 'dupe@test.com',
      password: 'Password123!',
      collegeCode: 'DUPE1',
      firebaseIdToken: 'verified-firebase-token',
    };
    expect((await request(app).post('/api/auth/register').send(body)).status).toBe(201);
    expect((await request(app).post('/api/auth/register').send(body)).status).toBe(409);
    expect(college).toBeTruthy();
  });
});

describe('Misc', () => {
  test('GET /health reports DB state and GET /api/meta/constants exposes the status table', async () => {
    const health = await request(app).get('/health');
    expect(health.status).toBe(200);
    const meta = await request(app).get('/api/meta/constants');
    expect(meta.body.constants.orderStatuses).toContain('PLACED');
    expect(meta.body.constants.allowedTransitions.PLACED).toEqual(['ACCEPTED', 'REJECTED', 'CANCELLED']);
  });
});
