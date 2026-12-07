const express = require('express');
const authenticate = require('../middleware/authenticate');
const { requirePlatformAdmin } = require('../middleware/authorize');
const ctrl = require('../controllers/platformController');

const router = express.Router();

router.use(authenticate, requirePlatformAdmin);

router.get('/colleges', ctrl.listColleges);
router.post('/colleges', ctrl.createCollege);
router.post('/colleges/:collegeId/admin', ctrl.createCollegeAdmin);

module.exports = router;
