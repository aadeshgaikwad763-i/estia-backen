const express = require('express');
const authenticate = require('../middleware/authenticate');
const { requirePlatformAdmin } = require('../middleware/authorize');
const ctrl = require('../controllers/platformController');

const router = express.Router();

router.use(authenticate, requirePlatformAdmin);

router.get('/colleges', ctrl.listColleges);
router.get('/overview', ctrl.overview);
router.post('/colleges', ctrl.createCollege);
router.post('/colleges/:collegeId/admin', ctrl.createCollegeAdmin);
router.patch('/colleges/:collegeId/status', ctrl.setCollegeStatus);

module.exports = router;
