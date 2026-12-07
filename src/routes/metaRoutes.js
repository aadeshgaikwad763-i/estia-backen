const express = require('express');
const C = require('../config/constants');
const { ALL_TENANT_ROLES } = require('../config/roles');

const router = express.Router();

// Public, static: lets every frontend read the status constants and the
// allowed-transition table instead of hard-coding them.
router.get('/constants', (req, res) => {
  res.json({
    success: true,
    constants: {
      roles: ALL_TENANT_ROLES,
      orderStatuses: C.ALL_ORDER_STATUSES,
      terminalStatuses: C.TERMINAL_STATUSES,
      activeStatuses: C.ACTIVE_STATUSES,
      deliveryActiveStatuses: C.DELIVERY_ACTIVE_STATUSES,
      allowedTransitions: C.ALLOWED_TRANSITIONS,
      transitionRoles: C.TRANSITION_ROLES,
      locationKinds: C.ALL_LOCATION_KINDS,
      notificationTypes: C.ALL_NOTIFICATION_TYPES,
      limits: { ...C.ORDER_LIMITS, maxQuantityPerItem: C.ORDER_LIMITS.MAX_QUANTITY_PER_ITEM },
      timezone: C.BUSINESS_TIMEZONE,
    },
  });
});

module.exports = router;
