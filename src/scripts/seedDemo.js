/**
 * Optional DEVELOPMENT helper: creates one demo college with one user per role,
 * a few food categories and menu items, so teammates can start calling the API
 * immediately. Idempotent - safe to run twice. Refuses to run in production.
 *
 *   npm run seed:demo
 *
 * Demo logins (password for all: Demo@12345):
 *   student@demo.estia   teacher@demo.estia   admin@demo.estia
 *   canteen@demo.estia   delivery@demo.estia
 * Public student registration code for this college: DEMO
 */
require('dotenv').config();
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const College = require('../models/College');
const User = require('../models/User');
const FoodCategory = require('../models/FoodCategory');
const Food = require('../models/Food');
const { TENANT_ROLES } = require('../config/roles');

const PASSWORD = 'Demo@12345';

const MENU = {
  Snacks: [
    ['Veg Sandwich', 'Grilled veg sandwich', 40],
    ['Samosa', 'Crispy potato samosa (2 pcs)', 20],
    ['Vada Pav', 'Mumbai style', 15],
  ],
  Meals: [
    ['Veg Thali', 'Roti, sabzi, dal, rice', 80],
    ['Paneer Rice Bowl', 'Paneer masala with jeera rice', 95],
  ],
  Beverages: [
    ['Masala Chai', 'Hot tea', 10],
    ['Cold Coffee', 'Chilled, with ice cream', 50],
  ],
};

async function main() {
  if (env.nodeEnv === 'production') throw new Error('seed:demo must not run in production');
  await connectDB();

  let college = await College.findOne({ code: 'DEMO' });
  if (!college) college = await College.create({ name: 'Demo College', code: 'DEMO', address: 'Mumbai' });

  const passwordHash = await User.hashPassword(PASSWORD);
  let canteenUser;
  for (const role of Object.values(TENANT_ROLES)) {
    const email = `${role}@demo.estia`;
    let user = await User.findOne({ email });
    if (!user) {
      user = await User.create({ name: `Demo ${role}`, email, passwordHash, role, college: college._id });
    }
    if (role === TENANT_ROLES.CANTEEN) canteenUser = user;
  }

  for (const [catName, foods] of Object.entries(MENU)) {
    let category = await FoodCategory.findOne({ college: college._id, nameKey: catName.toLowerCase() });
    if (!category) {
      category = await FoodCategory.create({ college: college._id, name: catName, nameKey: catName.toLowerCase() });
    }
    for (const [name, description, price] of foods) {
      const exists = await Food.findOne({ college: college._id, nameKey: name.toLowerCase() });
      if (!exists) {
        await Food.create({
          college: college._id,
          name,
          nameKey: name.toLowerCase(),
          description,
          pricePaise: Math.round(price * 100),
          category: category._id,
          createdBy: canteenUser._id,
        });
      }
    }
  }

  // eslint-disable-next-line no-console
  console.log(`Demo data ready. College code: DEMO. Password for all demo users: ${PASSWORD}`);
  await disconnectDB();
}

main().catch(async (err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  try {
    await mongoose.disconnect();
  } catch (_) {
    /* noop */
  }
  process.exit(1);
});
