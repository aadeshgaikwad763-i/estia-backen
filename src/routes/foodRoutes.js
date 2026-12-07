const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { STAFF_ROLES } = require('../config/constants');
const ctrl = require('../controllers/foodController');

const router = express.Router();
router.use(authenticate);

router.get('/', ctrl.listFoods); // any authenticated role (non-staff see only available items)
router.get('/:id', ctrl.getFood);
router.post('/', authorize(...STAFF_ROLES), ctrl.createFood);
router.put('/:id', authorize(...STAFF_ROLES), ctrl.updateFood);
router.patch('/:id/availability', authorize(...STAFF_ROLES), ctrl.setAvailability);
router.delete('/:id', authorize(...STAFF_ROLES), ctrl.deleteFood);

module.exports = router;
