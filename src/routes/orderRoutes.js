const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { CUSTOMER_ROLES, STAFF_ROLES } = require('../config/constants');
const ctrl = require('../controllers/orderController');

const router = express.Router();
router.use(authenticate);

router.post('/', authorize(...CUSTOMER_ROLES), ctrl.createOrder);
router.get('/my', authorize(...CUSTOMER_ROLES), ctrl.listMyOrders); // must stay above '/:id'
router.post('/:orderId/assign', authorize(...STAFF_ROLES), ctrl.assignDelivery); // agreed contract
router.get('/:id', ctrl.getOrder); // visibility rules are enforced per role in the service (404 otherwise)
router.get('/:id/history', ctrl.getOrderHistory);
router.post('/:id/cancel', authorize(...CUSTOMER_ROLES, ...STAFF_ROLES), ctrl.cancelOrder);
router.post('/:id/rating', authorize(...CUSTOMER_ROLES), ctrl.rateOrder);

module.exports = router;
