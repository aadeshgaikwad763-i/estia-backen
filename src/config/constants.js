/**
 * Centralised business constants for the canteen domain.
 *
 * EVERY module (student ordering, canteen/admin, delivery) must import status
 * names from here - never hard-code the strings 'PLACED', 'READY', ... in a
 * controller, a test or a frontend. The frontend receives the same values in
 * API responses and in GET /api/meta/constants (see API_CONTRACT.md).
 */
const { TENANT_ROLES } = require('./roles');

// ---------------------------------------------------------------- statuses
const ORDER_STATUS = Object.freeze({
  PLACED: 'PLACED', // student/teacher created it, canteen has not responded
  ACCEPTED: 'ACCEPTED', // canteen accepted it
  REJECTED: 'REJECTED', // canteen rejected it (terminal)
  PREPARING: 'PREPARING', // food is being prepared
  READY: 'READY', // food is ready; waiting for canteen/admin to assign a delivery person
  ASSIGNED: 'ASSIGNED', // a delivery person has been assigned (only possible from READY)
  PICKED_UP: 'PICKED_UP', // delivery person has collected it from the canteen
  DELIVERED: 'DELIVERED', // handed to the customer (terminal)
  CANCELLED: 'CANCELLED', // cancelled by the customer or by staff (terminal)
});

const ALL_ORDER_STATUSES = Object.values(ORDER_STATUS);

const TERMINAL_STATUSES = Object.freeze([
  ORDER_STATUS.REJECTED,
  ORDER_STATUS.DELIVERED,
  ORDER_STATUS.CANCELLED,
]);

// "Active" = the canteen/delivery still has work to do on the order.
const ACTIVE_STATUSES = Object.freeze([
  ORDER_STATUS.ACCEPTED,
  ORDER_STATUS.PREPARING,
  ORDER_STATUS.READY,
  ORDER_STATUS.ASSIGNED,
  ORDER_STATUS.PICKED_UP,
]);

// Statuses a delivery person sees as "my current deliveries".
const DELIVERY_ACTIVE_STATUSES = Object.freeze([ORDER_STATUS.ASSIGNED, ORDER_STATUS.PICKED_UP]);

// "Pending" = waiting for the canteen to accept/reject.
const PENDING_STATUSES = Object.freeze([ORDER_STATUS.PLACED]);

// A delivery person may be assigned ONLY when the order is READY.
const ASSIGNABLE_STATUSES = Object.freeze([ORDER_STATUS.READY]);

// -------------------------------------------------------------- transitions
// Single source of truth for "which status may follow which".
const ALLOWED_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PLACED]: [ORDER_STATUS.ACCEPTED, ORDER_STATUS.REJECTED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.ACCEPTED]: [ORDER_STATUS.PREPARING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PREPARING]: [ORDER_STATUS.READY, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.READY]: [ORDER_STATUS.ASSIGNED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.ASSIGNED]: [ORDER_STATUS.PICKED_UP, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PICKED_UP]: [ORDER_STATUS.DELIVERED],
  [ORDER_STATUS.REJECTED]: [],
  [ORDER_STATUS.DELIVERED]: [],
  [ORDER_STATUS.CANCELLED]: [],
});

// Who may drive an order INTO a given status. (Ownership checks - "is this
// MY order / MY assignment" - are enforced separately in orderService.)
const STAFF_ROLES = Object.freeze([TENANT_ROLES.CANTEEN, TENANT_ROLES.ADMIN]);
const CUSTOMER_ROLES = Object.freeze([TENANT_ROLES.STUDENT, TENANT_ROLES.TEACHER]);

const TRANSITION_ROLES = Object.freeze({
  [ORDER_STATUS.ACCEPTED]: STAFF_ROLES,
  [ORDER_STATUS.REJECTED]: STAFF_ROLES,
  [ORDER_STATUS.PREPARING]: STAFF_ROLES,
  [ORDER_STATUS.READY]: STAFF_ROLES,
  [ORDER_STATUS.ASSIGNED]: STAFF_ROLES, // reached via POST /api/orders/:orderId/assign
  [ORDER_STATUS.PICKED_UP]: [TENANT_ROLES.DELIVERY],
  [ORDER_STATUS.DELIVERED]: [TENANT_ROLES.DELIVERY],
  [ORDER_STATUS.CANCELLED]: [...CUSTOMER_ROLES, ...STAFF_ROLES],
});

// A customer may only cancel while the canteen has not yet accepted the order.
const CUSTOMER_CANCELLABLE_STATUSES = Object.freeze([ORDER_STATUS.PLACED]);

// Which Order field records WHEN each status was reached.
const STATUS_TIMESTAMP_FIELD = Object.freeze({
  [ORDER_STATUS.ACCEPTED]: 'acceptedAt',
  [ORDER_STATUS.REJECTED]: 'rejectedAt',
  [ORDER_STATUS.PREPARING]: 'preparingAt',
  [ORDER_STATUS.READY]: 'readyAt',
  [ORDER_STATUS.ASSIGNED]: 'assignedAt',
  [ORDER_STATUS.PICKED_UP]: 'pickedUpAt',
  [ORDER_STATUS.DELIVERED]: 'deliveredAt',
  [ORDER_STATUS.CANCELLED]: 'cancelledAt',
});

// Statuses that REQUIRE a human-readable reason in the request body.
const REASON_REQUIRED_STATUSES = Object.freeze([ORDER_STATUS.REJECTED]);

// ----------------------------------------------------------- notifications
const NOTIFICATION_TYPE = Object.freeze({
  ORDER_ACCEPTED: 'ORDER_ACCEPTED',
  ORDER_REJECTED: 'ORDER_REJECTED',
  ORDER_PREPARING: 'ORDER_PREPARING',
  ORDER_READY: 'ORDER_READY',
  DELIVERY_ASSIGNED: 'DELIVERY_ASSIGNED',
  ORDER_PICKED_UP: 'ORDER_PICKED_UP',
  ORDER_DELIVERED: 'ORDER_DELIVERED',
  ORDER_CANCELLED: 'ORDER_CANCELLED',
});

const ALL_NOTIFICATION_TYPES = Object.values(NOTIFICATION_TYPE);

const STATUS_TO_NOTIFICATION_TYPE = Object.freeze({
  [ORDER_STATUS.ACCEPTED]: NOTIFICATION_TYPE.ORDER_ACCEPTED,
  [ORDER_STATUS.REJECTED]: NOTIFICATION_TYPE.ORDER_REJECTED,
  [ORDER_STATUS.PREPARING]: NOTIFICATION_TYPE.ORDER_PREPARING,
  [ORDER_STATUS.READY]: NOTIFICATION_TYPE.ORDER_READY,
  [ORDER_STATUS.PICKED_UP]: NOTIFICATION_TYPE.ORDER_PICKED_UP,
  [ORDER_STATUS.DELIVERED]: NOTIFICATION_TYPE.ORDER_DELIVERED,
  [ORDER_STATUS.CANCELLED]: NOTIFICATION_TYPE.ORDER_CANCELLED,
});

// ------------------------------------------------------------------ orders
const LOCATION_KIND = Object.freeze({
  LAB: 'lab',
  ROOM: 'room',
});
const ALL_LOCATION_KINDS = Object.values(LOCATION_KIND);

const ORDER_LIMITS = Object.freeze({
  MAX_DISTINCT_ITEMS: 25,
  MAX_QUANTITY_PER_ITEM: 20,
  MAX_ORDER_TOTAL_PAISE: 50000 * 100, // Rs 50,000 sanity ceiling
});

const FOOD_LIMITS = Object.freeze({
  MAX_PRICE_PAISE: 10000 * 100, // Rs 10,000 per item
});

const PAGINATION = Object.freeze({ DEFAULT_LIMIT: 20, MAX_LIMIT: 100 });

// Business-day arithmetic always uses this zone (India has no DST).
const BUSINESS_TIMEZONE = 'Asia/Kolkata';
const BUSINESS_TZ_OFFSET_MINUTES = 330; // UTC+05:30

module.exports = {
  ORDER_STATUS,
  ALL_ORDER_STATUSES,
  TERMINAL_STATUSES,
  ACTIVE_STATUSES,
  DELIVERY_ACTIVE_STATUSES,
  PENDING_STATUSES,
  ASSIGNABLE_STATUSES,
  ALLOWED_TRANSITIONS,
  TRANSITION_ROLES,
  STAFF_ROLES,
  CUSTOMER_ROLES,
  CUSTOMER_CANCELLABLE_STATUSES,
  STATUS_TIMESTAMP_FIELD,
  REASON_REQUIRED_STATUSES,
  NOTIFICATION_TYPE,
  ALL_NOTIFICATION_TYPES,
  STATUS_TO_NOTIFICATION_TYPE,
  LOCATION_KIND,
  ALL_LOCATION_KINDS,
  ORDER_LIMITS,
  FOOD_LIMITS,
  PAGINATION,
  BUSINESS_TIMEZONE,
  BUSINESS_TZ_OFFSET_MINUTES,
};
