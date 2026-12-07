const express = require('express');
const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const ctrl = require('../controllers/publicController');

const router = express.Router();
const registrationLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000,
  limit: env.collegeRegisterRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: { success: false, message: 'Too many college registration attempts. Please try again later.', code: 'TOO_MANY_ATTEMPTS' },
});
const burstLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.nodeEnv === 'test' ? 100000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: { success: false, message: 'Too many college registration attempts. Please wait and try again.', code: 'TOO_MANY_ATTEMPTS' },
});

router.post('/colleges/register', burstLimiter, registrationLimiter, ctrl.registerCollege);
module.exports = router;
