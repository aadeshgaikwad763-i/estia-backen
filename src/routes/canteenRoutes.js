const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { STAFF_ROLES } = require('../config/constants');
const ctrl = require('../controllers/canteenController');
const orderCtrl = require('../controllers/orderController');

const router = express.Router();
router.use(authenticate, authorize(...STAFF_ROLES));

router.get('/dashboard', ctrl.dashboard);
router.get('/reports/sales', ctrl.salesReport);
router.get('/reports/foods', ctrl.foodReport);
router.get('/reports/ratings', ctrl.foodRatings);
router.get('/orders', ctrl.listOrders);
router.get('/delivery-staff', ctrl.listDeliveryStaff);
router.post('/orders/:id/accept', ctrl.acceptOrder);
router.post('/orders/:id/reject', ctrl.rejectOrder);
router.post('/orders/:id/preparing', ctrl.startPreparing);
router.post('/orders/:id/ready', ctrl.markReady);
router.post('/orders/:id/assign', orderCtrl.assignDelivery);

module.exports = router;
