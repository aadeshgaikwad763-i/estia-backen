/**
 * One-off CLI script to bootstrap the very first platform admin account.
 * This is deliberately NOT an HTTP endpoint - platformRole can only ever be
 * granted by someone with direct database/deploy access running this
 * script, never by any client request. Run with: npm run seed:platform-admin
 */
require('dotenv').config();
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const College = require('../models/College');
const User = require('../models/User');
const { TENANT_ROLES, PLATFORM_ROLES } = require('../config/roles');

async function main() {
  if (!env.platformAdminEmail || !env.platformAdminPassword) {
    throw new Error('Set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD before running this script');
  }

  await connectDB();

  const existing = await User.findOne({ email: env.platformAdminEmail.toLowerCase() });
  if (existing) {
    console.log('Platform admin already exists, skipping.');
    await disconnectDB();
    return;
  }

  // Platform admins still need *a* college on their user record because
  // `college` is required on every user for schema consistency, but their
  // authority comes entirely from platformRole, not from this college.
  let homeCollege = await College.findOne({ code: 'ESTIA-PLATFORM' });
  if (!homeCollege) {
    homeCollege = await College.create({
      name: 'ESTIA Platform (internal)',
      code: 'ESTIA-PLATFORM',
    });
  }

  const passwordHash = await User.hashPassword(env.platformAdminPassword);
  await User.create({
    name: 'ESTIA Platform Admin',
    email: env.platformAdminEmail.toLowerCase(),
    passwordHash,
    role: TENANT_ROLES.ADMIN,
    college: homeCollege._id,
    platformRole: PLATFORM_ROLES.PLATFORM_ADMIN,
  });

  console.log(`Platform admin created: ${env.platformAdminEmail}`);
  await disconnectDB();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await mongoose.disconnect();
  } catch (_) {
    /* noop */
  }
  process.exit(1);
});
