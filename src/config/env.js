require('dotenv').config();

function required(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || String(value).trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function validateProductionConfig({ mongoUri, jwtAccessSecret }) {
  if (!mongoUri || !String(mongoUri).trim()) {
    throw new Error('MONGO_URI must be explicitly configured in production');
  }
  if (!jwtAccessSecret || String(jwtAccessSecret).trim().length < 64) {
    throw new Error('JWT_ACCESS_SECRET must be explicitly configured with at least 64 characters in production');
  }
}

const nodeEnv = process.env.NODE_ENV || 'development';
const mongoUri =
  nodeEnv === 'test'
    ? process.env.MONGO_URI_TEST
    : required('MONGO_URI', nodeEnv === 'production' ? undefined : 'mongodb://127.0.0.1:27017/estia');
const jwtAccessSecret = required(
  'JWT_ACCESS_SECRET',
  nodeEnv === 'test' ? 'test_access_secret_used_only_in_tests' : undefined
);

if (nodeEnv === 'production') {
  validateProductionConfig({ mongoUri, jwtAccessSecret });
}

const env = {
  nodeEnv,
  port: parseInt(process.env.PORT || '5000', 10),
  mongoUri,
  jwtAccessSecret,
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
  jwtRefreshExpiresInDays: parseInt(process.env.JWT_REFRESH_EXPIRES_IN_DAYS || '30', 10),

  // CORS: comma separated list of allowed browser origins, e.g.
  // "http://localhost:3000,https://estia.example.com". Empty in development/test
  // = allow any origin; empty in production = no cross-origin browser access.
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),

  // Set to 1 when running behind a reverse proxy/load balancer so req.ip and
  // the rate limiter see the real client address.
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : false,

  authRateLimitMax: parseInt(
    process.env.AUTH_RATE_LIMIT_MAX || (process.env.NODE_ENV === 'test' ? '100000' : '30'),
    10
  ),
  firebaseAuthRateLimitMax: parseInt(
    process.env.FIREBASE_AUTH_RATE_LIMIT_MAX || (process.env.NODE_ENV === 'test' ? '100000' : '10'),
    10
  ),
  firebaseProjectId: process.env.FIREBASE_PROJECT_ID || '',
  // A Firebase ID token is only accepted if the user actually signed in (email/password or Google) within this
  // many seconds. Stops a stolen/old ID token (valid up to 1h) from being exchanged for ESTIA tokens.
  firebaseMaxAuthAgeSeconds: parseInt(process.env.FIREBASE_MAX_AUTH_AGE_SECONDS || '300', 10),

  // Where uploaded food photos are stored. In production point this at a PERSISTENT disk/volume.
  uploadDir: require('path').resolve(process.env.UPLOAD_DIR || require('path').join(__dirname, '..', '..', 'uploads')),

  // Optional: store food photos in Firebase Storage instead of the server disk (survives redeploys).
  // e.g. my-project.firebasestorage.app  (needs FIREBASE_PROJECT_ID + service account)
  firebaseStorageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',

  collegeRegisterRateLimitMax: parseInt(
    process.env.COLLEGE_REGISTER_RATE_LIMIT_MAX || (process.env.NODE_ENV === 'test' ? '100000' : '3'),
    10
  ),
  trialDays: parseInt(process.env.TRIAL_DAYS || '30', 10),
  trialStudentLimit: parseInt(process.env.TRIAL_STUDENT_LIMIT || '50', 10),
  idleCollegeCleanupDays: parseInt(process.env.IDLE_COLLEGE_CLEANUP_DAYS || '90', 10),

  // Automatic delivery-partner assignment when an order becomes READY. The background sweep that retries
  // unassigned READY orders runs every AUTO_ASSIGN_INTERVAL_MS (kept between 30 and 60 seconds).
  autoAssignDelivery: process.env.AUTO_ASSIGN_DELIVERY !== 'false',
  autoAssignIntervalMs: Math.min(60000, Math.max(30000, parseInt(process.env.AUTO_ASSIGN_INTERVAL_MS, 10) || 30000)),

  bcryptSaltRounds: parseInt(process.env.BCRYPT_SALT_ROUNDS || '12', 10),

  platformAdminEmail: process.env.PLATFORM_ADMIN_EMAIL,
  platformAdminPassword: process.env.PLATFORM_ADMIN_PASSWORD,
};

module.exports = env;
