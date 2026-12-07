const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { STAFF_ROLES } = require('../config/constants');
const ctrl = require('../controllers/categoryController');

const router = express.Router();
router.use(authenticate);

router.get('/', ctrl.listCategories); // any authenticated role
router.post('/', authorize(...STAFF_ROLES), ctrl.createCategory);
router.put('/:id', authorize(...STAFF_ROLES), ctrl.updateCategory);
router.delete('/:id', authorize(...STAFF_ROLES), ctrl.deleteCategory);

module.exports = router;
