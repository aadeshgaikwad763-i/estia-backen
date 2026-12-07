const request = require('supertest');
const app = require('../src/app');
const College = require('../src/models/College');
const User = require('../src/models/User');
const mongoose = require('mongoose');
const Food = require('../src/models/Food');
const FoodCategory = require('../src/models/FoodCategory');
const Order = require('../src/models/Order');
const { TENANT_ROLES } = require('../src/config/roles');

let counter = 0;
function unique(prefix) {
  counter += 1;
  return `${prefix}${Date.now()}${counter}`;
}

async function createCollege(overrides = {}) {
  return College.create({
    name: overrides.name || 'Test College',
    code: overrides.code || unique('COL'),
    isActive: overrides.isActive !== undefined ? overrides.isActive : true,
  });
}

/**
 * Creates a user directly in the DB (bypassing the public API), used for
 * seeding privileged roles that CANNOT be created through public
 * registration, e.g. teacher/admin/canteen/delivery/platform_admin.
 */
async function createUserDirect({
  college,
  role,
  email = unique('user') + '@test.com',
  password = 'Password123!',
  name = 'Test User',
  platformRole = null,
}) {
  const passwordHash = await User.hashPassword(password);
  const user = await User.create({
    name,
    email: email.toLowerCase(),
    passwordHash,
    role,
    college: college._id,
    platformRole,
  });
  return { user, email, password };
}

async function login(email, password) {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  return res.body; // { success, user, accessToken, refreshToken }
}

function authHeader(accessToken) {
  return { Authorization: `Bearer ${accessToken}` };
}

/**
 * One college with one logged-in user per role.
 * users.student / users.teacher / users.admin / users.canteen / users.delivery
 * each = { user, email, password, token }.
 */
async function setupCollege(code) {
  const college = await createCollege(code ? { code } : {});
  const users = {};
  for (const role of Object.values(TENANT_ROLES)) {
    const created = await createUserDirect({ college, role, email: `${role}-${unique('u')}@test.com` });
    const tokens = await login(created.email, created.password);
    users[role] = { ...created, token: tokens.accessToken };
  }
  return { college, users };
}

/** An extra logged-in user of `role` in `college` (e.g. a second delivery person). */
async function addUser(college, role) {
  const created = await createUserDirect({ college, role, email: `${role}-${unique('x')}@test.com` });
  const tokens = await login(created.email, created.password);
  return { ...created, token: tokens.accessToken };
}

async function createCategoryDirect(college, name = 'Snacks') {
  return FoodCategory.create({ college: college._id, name, nameKey: name.toLowerCase() });
}

async function createFoodDirect(college, category, { name = 'Samosa', price = 20, isAvailable = true, createdBy } = {}) {
  return Food.create({
    college: college._id,
    name,
    nameKey: name.toLowerCase(),
    pricePaise: Math.round(price * 100),
    category: category._id,
    isAvailable,
    createdBy: createdBy || new mongoose.Types.ObjectId(),
  });
}

// Inserts an Order document directly (bypassing the API) so tests can pin
// createdAt / deliveredAt / status exactly - used by the dashboard tests.
async function createOrderDirect({ college, customer, status = 'PLACED', totalPaise = 10000, createdAt, deliveredAt = null, seq = 1 }) {
  return Order.create({
    college: college._id,
    orderNumber: `ORD-${String(seq).padStart(6, '0')}-${unique('')}`,
    customer: customer._id,
    items: [
      { food: new mongoose.Types.ObjectId(), name: 'Item', unitPricePaise: totalPaise, quantity: 1, lineTotalPaise: totalPaise },
    ],
    itemCount: 1,
    totalAmountPaise: totalPaise,
    location: { kind: 'lab', name: 'Lab 1' },
    status,
    createdAt,
    deliveredAt,
  });
}

const orderBody = (items, extra = {}) => ({
  items,
  location: { kind: 'lab', name: 'Lab 3' },
  ...extra,
});

module.exports = {
  app,
  request,
  createCollege,
  createUserDirect,
  login,
  authHeader,
  unique,
  setupCollege,
  addUser,
  createCategoryDirect,
  createFoodDirect,
  createOrderDirect,
  orderBody,
};
