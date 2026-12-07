/**
 * Pure order-status rules (no database access, fully unit-testable).
 * The tables themselves live in config/constants.js.
 */
const ApiError = require('./ApiError');
const {
  ALL_ORDER_STATUSES,
  ALLOWED_TRANSITIONS,
  TRANSITION_ROLES,
  TERMINAL_STATUSES,
} = require('../config/constants');

function isValidStatus(status) {
  return ALL_ORDER_STATUSES.includes(status);
}

function isTerminal(status) {
  return TERMINAL_STATUSES.includes(status);
}

function canTransition(from, to) {
  return Boolean(ALLOWED_TRANSITIONS[from] && ALLOWED_TRANSITIONS[from].includes(to));
}

function rolesAllowedToSet(to) {
  return TRANSITION_ROLES[to] || [];
}

/**
 * Throws if `role` may not move an order from `from` to `to`.
 *   400 - `to` is not a known status
 *   403 - this ROLE is never allowed to set that status (checked first so an
 *         unauthorised caller learns nothing about the order's state)
 *   409 - the role is fine but the move is not valid from the current status
 */
function assertTransitionAllowed({ from, to, role }) {
  if (!isValidStatus(to)) {
    throw ApiError.badRequest(`Unknown order status '${to}'`);
  }
  if (!rolesAllowedToSet(to).includes(role)) {
    throw ApiError.forbidden(`Role '${role}' is not permitted to set order status to ${to}`);
  }
  if (!canTransition(from, to)) {
    throw ApiError.conflict(`Cannot change order status from ${from} to ${to}`);
  }
}

module.exports = { isValidStatus, isTerminal, canTransition, rolesAllowedToSet, assertTransitionAllowed };
