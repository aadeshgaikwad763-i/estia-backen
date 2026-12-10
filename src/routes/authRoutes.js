const express = require('express');
const rateLimit = require('express-rate-limit');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const ctrl = require('../controllers/authController');
const pushCtrl = require('../controllers/pushController');
const env = require('../config/env');

const router = express.Router();

// Basic brute-force mitigation on credential-guessing endpoints.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test', // tests log in dozens of users from one IP
  message: { success: false, message: 'Too many attempts, please try again later' },
});

const firebaseAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.firebaseAuthRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => env.nodeEnv === 'test',
  message: { success: false, message: 'Too many authentication attempts, please try again later' },
});

router.post('/register', authLimiter, ctrl.register);
router.post('/login', authLimiter, ctrl.login);
router.post('/firebase/login', firebaseAuthLimiter, ctrl.firebaseLogin);
router.post('/email/verify', firebaseAuthLimiter, ctrl.verifyEmail);
router.get('/firebase/methods', authenticate, ctrl.getLinkedFirebaseMethods);
router.post('/firebase/link', firebaseAuthLimiter, authenticate, ctrl.linkFirebaseIdentity);
router.post('/refresh', authLimiter, ctrl.refresh);
router.post('/logout', ctrl.logout);

router.post('/logout-all', authenticate, ctrl.logoutAll);
router.post('/push-token', authenticate, pushCtrl.registerToken);
router.delete('/push-token', authenticate, pushCtrl.unregisterToken);
router.get('/me', authenticate, ctrl.me);
router.patch('/me', authenticate, ctrl.updateMe);
router.post('/change-password', authLimiter, authenticate, ctrl.changePassword);

// Privileged account creation - tenant-scoped admin only. Always creates
// the account inside the admin's OWN college (see controller).
router.post('/staff', authenticate, authorize('admin'), ctrl.createStaff);

module.exports = router;
