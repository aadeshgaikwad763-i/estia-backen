const admin = require('firebase-admin');
const ApiError = require('../utils/ApiError');
const env = require('../config/env');

const INVALID_TOKEN_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/id-token-revoked',
  'auth/invalid-id-token',
  'auth/user-disabled',
  'auth/user-not-found',
]);

function getFirebaseApp() {
  if (!env.firebaseProjectId) {
    throw ApiError.unavailable('Firebase Authentication is not configured on the server');
  }

  let app = admin.apps.find((candidate) => candidate.name === 'estia-auth');
  if (!app) {
    try {
      app = admin.initializeApp(
        {
          credential: admin.credential.applicationDefault(),
          projectId: env.firebaseProjectId,
          ...(env.firebaseStorageBucket ? { storageBucket: env.firebaseStorageBucket } : {}),
        },
        'estia-auth'
      );
    } catch (error) {
      if (env.nodeEnv !== 'test') {
        // eslint-disable-next-line no-console
        console.error('[firebase-auth] initialization failed:', error.code || error.name);
      }
      throw ApiError.unavailable('Firebase Authentication credentials are unavailable on the server');
    }
  }

  return app;
}

function getFirebaseAuth() {
  return admin.auth(getFirebaseApp());
}

function getFirebaseMessaging() {
  return admin.messaging(getFirebaseApp());
}

/** Firebase Storage bucket (only when FIREBASE_STORAGE_BUCKET is configured). */
function getStorageBucket() {
  if (!env.firebaseStorageBucket) throw ApiError.unavailable('Firebase Storage is not configured on the server');
  return admin.storage(getFirebaseApp()).bucket(env.firebaseStorageBucket);
}

async function verifyFirebaseIdentity(idToken, provider) {
  if (!['google', 'password'].includes(provider)) {
    throw ApiError.unauthorized('The Firebase sign-in method is not supported');
  }

  let claims;
  try {
    claims = await getFirebaseAuth().verifyIdToken(idToken, true);
  } catch (error) {
    if (error.isApiError === true) throw error;
    if (INVALID_TOKEN_CODES.has(error.code)) {
      throw ApiError.unauthorized('Invalid or expired Firebase identity token');
    }
    if (env.nodeEnv !== 'test') {
      // eslint-disable-next-line no-console
      console.error('[firebase-auth] token verification failed:', error.code || error.name);
    }
    throw ApiError.unavailable('Firebase identity verification is temporarily unavailable');
  }

  const authTime = Number(claims.auth_time);
  const ageSeconds = Math.floor(Date.now() / 1000) - authTime;
  if (!Number.isFinite(authTime) || ageSeconds > env.firebaseMaxAuthAgeSeconds || ageSeconds < -60) {
    throw ApiError.unauthorized('Verification has expired. Please verify again.');
  }

  const expectedProvider = provider === 'google' ? 'google.com' : 'password';
  if (claims.firebase?.sign_in_provider !== expectedProvider || typeof claims.uid !== 'string' || !claims.uid) {
    throw ApiError.unauthorized('The Firebase identity does not match the selected sign-in method');
  }

  if (typeof claims.email !== 'string' || !claims.email.trim()) {
    throw ApiError.unauthorized('A verified email identity is required');
  }
  if (provider === 'google' && claims.email_verified !== true) {
    throw ApiError.unauthorized('A verified Google identity is required');
  }

  return {
    uid: claims.uid,
    provider,
    email: claims.email.trim().toLowerCase(),
    emailVerified: claims.email_verified === true,
  };
}

async function verifyEmailVerificationToken(idToken) {
  let claims;
  try {
    claims = await getFirebaseAuth().verifyIdToken(idToken, true);
  } catch (error) {
    if (error.isApiError === true) throw error;
    if (INVALID_TOKEN_CODES.has(error.code)) {
      throw ApiError.unauthorized('Invalid or expired Firebase identity token');
    }
    if (env.nodeEnv !== 'test') {
      // eslint-disable-next-line no-console
      console.error('[firebase-auth] token verification failed:', error.code || error.name);
    }
    throw ApiError.unavailable('Firebase identity verification is temporarily unavailable');
  }

  if (
    claims.firebase?.sign_in_provider !== 'password'
    || typeof claims.uid !== 'string'
    || !claims.uid
    || claims.email_verified !== true
    || typeof claims.email !== 'string'
    || !claims.email.trim()
  ) {
    throw ApiError.unauthorized('A verified email identity is required');
  }

  return { uid: claims.uid, email: claims.email.trim().toLowerCase() };
}

module.exports = { verifyFirebaseIdentity, verifyEmailVerificationToken, getFirebaseMessaging, getStorageBucket };
