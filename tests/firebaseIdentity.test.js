const mockApps = [];
const mockFirebaseAuth = { verifyIdToken: jest.fn() };

jest.mock('firebase-admin', () => ({
  get apps() {
    return mockApps;
  },
  credential: { applicationDefault: jest.fn(() => ({ type: 'application-default' })) },
  initializeApp: jest.fn((options, name) => {
    const app = { name, options };
    mockApps.push(app);
    return app;
  }),
  auth: jest.fn(() => mockFirebaseAuth),
}));

const env = require('../src/config/env');
const { verifyFirebaseIdentity, verifyEmailVerificationToken } = require('../src/services/firebaseIdentity');

const originalProjectId = env.firebaseProjectId;

beforeEach(() => {
  env.firebaseProjectId = 'test-firebase-project';
  mockApps.length = 0;
  mockFirebaseAuth.verifyIdToken.mockReset();
});

afterAll(() => {
  env.firebaseProjectId = originalProjectId;
});

describe('Firebase ID-token verification', () => {
  test('verifies tokens with revocation checking and enforces the Google provider claim', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'google-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'google.com' },
      email: 'person@example.test',
      email_verified: true,
    });

    await expect(verifyFirebaseIdentity('signed-token', 'google')).resolves.toEqual({
      uid: 'google-uid',
      provider: 'google',
      email: 'person@example.test',
      emailVerified: true,
    });
    expect(mockFirebaseAuth.verifyIdToken).toHaveBeenCalledWith('signed-token', true);
  });

  test('rejects expired provider tokens as unauthorized without exposing provider details', async () => {
    mockFirebaseAuth.verifyIdToken.mockRejectedValue({ code: 'auth/id-token-expired' });

    await expect(verifyFirebaseIdentity('expired-token', 'google')).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid or expired Firebase identity token',
    });
  });

  test('rejects a Google token without a verified email', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'google-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'google.com' },
      email: 'person@example.test',
      email_verified: false,
    });

    await expect(verifyFirebaseIdentity('unverified-token', 'google')).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test('rejects tokens authenticated through a different provider', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'password-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'password' },
      email: 'person@example.test',
      email_verified: true,
    });

    await expect(verifyFirebaseIdentity('password-token', 'google')).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test('requires server project configuration and maps provider outages to a safe 503', async () => {
    env.firebaseProjectId = '';
    await expect(verifyFirebaseIdentity('token', 'google')).rejects.toHaveProperty(
      'message',
      'Firebase Authentication is not configured on the server'
    );

    env.firebaseProjectId = 'test-firebase-project';
    mockFirebaseAuth.verifyIdToken.mockRejectedValue(new Error('private credential details'));
    const error = await verifyFirebaseIdentity('token', 'google').catch((caught) => caught);
    expect(error.statusCode).toBe(503);
    expect(error.message).toBe('Firebase identity verification is temporarily unavailable');
    expect(error.message).not.toContain('private credential details');
  });

  test('accepts a password-provider identity while its email is awaiting verification', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'password-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'password' },
      email: 'person@example.test',
      email_verified: false,
    });

    await expect(verifyFirebaseIdentity('password-token', 'password')).resolves.toEqual({
      uid: 'password-uid',
      provider: 'password',
      email: 'person@example.test',
      emailVerified: false,
    });
  });

  test('rejects a token whose sign-in is older than the allowed window (replay protection)', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'google-uid',
      auth_time: Math.floor(Date.now() / 1000) - env.firebaseMaxAuthAgeSeconds - 30,
      firebase: { sign_in_provider: 'google.com' },
      email: 'person@example.test',
      email_verified: true,
    });
    await expect(verifyFirebaseIdentity('old-token', 'google')).rejects.toMatchObject({ statusCode: 401 });
  });

  test('rejects a token without auth_time', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'google-uid',
      firebase: { sign_in_provider: 'google.com' },
      email: 'person@example.test',
      email_verified: true,
    });
    await expect(verifyFirebaseIdentity('no-auth-time', 'google')).rejects.toMatchObject({ statusCode: 401 });
  });

  test('rejects phone as an unsupported sign-in method', async () => {
    await expect(verifyFirebaseIdentity('tok', 'phone')).rejects.toMatchObject({ statusCode: 401 });
  });

  test('verifies a password token with a verified email without requiring recent auth_time', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'password-uid',
      firebase: { sign_in_provider: 'password' },
      email: 'person@example.test',
      email_verified: true,
    });

    await expect(verifyEmailVerificationToken('verified-token')).resolves.toEqual({
      uid: 'password-uid',
      email: 'person@example.test',
    });
  });

  test('rejects password tokens whose email is still unverified', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'password-uid',
      firebase: { sign_in_provider: 'password' },
      email: 'person@example.test',
      email_verified: false,
    });
    await expect(verifyEmailVerificationToken('unverified-token')).rejects.toMatchObject({ statusCode: 401 });
  });
});
