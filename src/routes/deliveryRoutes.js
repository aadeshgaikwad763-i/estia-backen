const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { TENANT_ROLES } = require('../config/roles');
const ctrl = require('../controllers/deliveryController');

const router = express.Router();
router.use(authenticate, authorize(TENANT_ROLES.DELIVERY));

router.get('/dashboard', ctrl.dashboard);
router.get('/orders', ctrl.listAssigned);
router.get('/orders/:id', ctrl.getAssignment);
router.post('/orders/:id/pickup', ctrl.markPickedUp);
router.post('/orders/:id/deliver', ctrl.markDelivered);
router.get('/history', ctrl.history);

module.exports = router;
