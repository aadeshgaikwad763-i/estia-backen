const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { TENANT_ROLES } = require('../config/roles');
const ctrl = require('../controllers/userController');

const router = express.Router();

router.use(authenticate, authorize(TENANT_ROLES.ADMIN));

router.get('/', ctrl.listUsers);
router.get('/:id/audit', ctrl.getUserAudit);
router.get('/:id', ctrl.getUser);
router.patch('/:id', ctrl.updateUser);
router.patch('/:id/status', ctrl.setUserActive);
router.post('/:id/approve', ctrl.approveUser);
router.post('/:id/reject', ctrl.rejectUser);

module.exports = router;
