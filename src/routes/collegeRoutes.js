const express = require('express');
const rateLimit = require('express-rate-limit');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const env = require('../config/env');
const ctrl = require('../controllers/collegeController');

const router = express.Router();
const codeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: env.nodeEnv === 'test' ? 100000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: { success: false, message: 'Too many code regeneration attempts. Please try again later.' },
});

router.get('/canteen-status', authenticate, ctrl.getCanteenStatus);
router.use(authenticate, authorize('admin'));
router.get('/me', ctrl.getMyCollege);
router.post('/regenerate-code', codeLimiter, ctrl.regenerateCode);
router.patch('/settings', ctrl.updateSettings);

module.exports = router;
