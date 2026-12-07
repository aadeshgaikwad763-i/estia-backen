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
const { verifyFirebaseIdentity } = require('../src/services/firebaseIdentity');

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
      uid: 'phone-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' },
      phone_number: '+919876543210',
    });

    await expect(verifyFirebaseIdentity('phone-token', 'google')).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test('requires server project configuration and maps provider outages to a safe 503', async () => {
    env.firebaseProjectId = '';
    await expect(verifyFirebaseIdentity('token', 'phone')).rejects.toHaveProperty(
      'message',
      'Firebase Authentication is not configured on the server'
    );

    env.firebaseProjectId = 'test-firebase-project';
    mockFirebaseAuth.verifyIdToken.mockRejectedValue(new Error('private credential details'));
    const error = await verifyFirebaseIdentity('token', 'phone').catch((caught) => caught);
    expect(error.statusCode).toBe(503);
    expect(error.message).toBe('Firebase identity verification is temporarily unavailable');
    expect(error.message).not.toContain('private credential details');
  });

  test('requires a verified E.164 phone identity', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'phone-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' },
      phone_number: '9876543210',
    });

    await expect(verifyFirebaseIdentity('phone-token', 'phone')).rejects.toMatchObject({
      statusCode: 401,
    });
  });

  test('rejects a token whose sign-in is older than the allowed window (replay protection)', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'phone-uid',
      auth_time: Math.floor(Date.now() / 1000) - env.firebaseMaxAuthAgeSeconds - 30,
      firebase: { sign_in_provider: 'phone' },
      phone_number: '+919876543210',
    });
    await expect(verifyFirebaseIdentity('old-token', 'phone')).rejects.toMatchObject({ statusCode: 401 });
  });

  test('rejects a token without auth_time', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'phone-uid',
      firebase: { sign_in_provider: 'phone' },
      phone_number: '+919876543210',
    });
    await expect(verifyFirebaseIdentity('no-auth-time', 'phone')).rejects.toMatchObject({ statusCode: 401 });
  });

  test('rejects a phone token used as a Google login (provider mismatch)', async () => {
    mockFirebaseAuth.verifyIdToken.mockResolvedValue({
      uid: 'phone-uid',
      auth_time: Math.floor(Date.now() / 1000),
      firebase: { sign_in_provider: 'phone' },
      phone_number: '+919876543210',
    });
    await expect(verifyFirebaseIdentity('tok', 'google')).rejects.toMatchObject({ statusCode: 401 });
  });
});
