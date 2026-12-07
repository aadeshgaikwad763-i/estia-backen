const express = require('express');
const authenticate = require('../middleware/authenticate');
const { authorize } = require('../middleware/authorize');
const { TENANT_ROLES } = require('../config/roles');
const ctrl = require('../controllers/noticeController');

const router = express.Router();

router.use(authenticate);

router.get('/', ctrl.listNotices);
router.get('/:id', ctrl.getNotice);
router.post('/', authorize(TENANT_ROLES.TEACHER, TENANT_ROLES.ADMIN), ctrl.createNotice);
router.put('/:id', authorize(TENANT_ROLES.TEACHER, TENANT_ROLES.ADMIN), ctrl.updateNotice);
router.delete('/:id', authorize(TENANT_ROLES.ADMIN), ctrl.deleteNotice);

module.exports = router;
