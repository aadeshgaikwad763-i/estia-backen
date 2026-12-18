// Runs before every test file (jest `setupFiles`). Cheap bcrypt rounds keep the
// suite fast; production uses BCRYPT_SALT_ROUNDS from .env (default 12).
process.env.NODE_ENV = 'test';
process.env.BCRYPT_SALT_ROUNDS = process.env.BCRYPT_SALT_ROUNDS || '4';
// A developer's local .env (copied from .env.example) sets AUTH_RATE_LIMIT_MAX=30.
// Every test logs in several users, so that limit would start returning 429
// (and then 401s) part-way through the suite. dotenv never overrides variables
// that are already set, so pinning it here makes the suite independent of .env.
process.env.AUTH_RATE_LIMIT_MAX = '100000';
// Existing suites assign delivery people by hand; autoAssign.test.js switches the feature on for itself.
process.env.AUTO_ASSIGN_DELIVERY = 'false';
