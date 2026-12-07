require('dotenv').config();
const env = require('../config/env');
const db = require('../config/db');
const College = require('../models/College');
const User = require('../models/User');
const Food = require('../models/Food');
const FoodCategory = require('../models/FoodCategory');
const Notice = require('../models/Notice');
const Notification = require('../models/Notification');
const Order = require('../models/Order');

async function main() {
  await db.connectDB();
  const apply = process.argv.includes('--apply');
  const cutoff = new Date(Date.now() - env.idleCollegeCleanupDays * 24 * 60 * 60 * 1000);
  const candidates = await College.find({
    registeredVia: 'self',
    activated: false,
    createdAt: { $lt: cutoff },
  }).sort({ createdAt: 1 });

  const eligible = [];
  for (const college of candidates) {
    const hasOrder = await Order.exists({ college: college._id });
    if (!hasOrder) eligible.push(college);
  }

  for (const college of eligible) {
    // eslint-disable-next-line no-console
    console.log(`${apply ? 'DELETE' : 'DRY-RUN'} ${college._id} ${college.name} (${college.code})`);
  }

  if (apply) {
    for (const college of eligible) {
      const id = college._id;
      await Promise.all([
        User.deleteMany({ college: id }),
        Food.deleteMany({ college: id }),
        FoodCategory.deleteMany({ college: id }),
        Notice.deleteMany({ college: id }),
        Notification.deleteMany({ college: id }),
      ]);
      await College.deleteOne({ _id: id });
    }
  }
  await db.disconnectDB();
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error.message);
  process.exitCode = 1;
});
