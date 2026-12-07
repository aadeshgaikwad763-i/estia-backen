const { assertTransitionAllowed, canTransition } = require('../../src/utils/statusMachine');
const C = require('../../src/config/constants');
const { TENANT_ROLES } = require('../../src/config/roles');

const S = C.ORDER_STATUS;

describe('status transition table', () => {
  test('happy path is allowed step by step', () => {
    const path = [S.PLACED, S.ACCEPTED, S.PREPARING, S.READY, S.ASSIGNED, S.PICKED_UP, S.DELIVERED];
    for (let i = 0; i < path.length - 1; i += 1) {
      expect(canTransition(path[i], path[i + 1])).toBe(true);
    }
  });

  test('terminal statuses have no outgoing transitions', () => {
    for (const t of C.TERMINAL_STATUSES) {
      expect(C.ALLOWED_TRANSITIONS[t]).toEqual([]);
      for (const to of C.ALL_ORDER_STATUSES) expect(canTransition(t, to)).toBe(false);
    }
  });

  test('no skipping and no going backwards', () => {
    expect(canTransition(S.PLACED, S.PREPARING)).toBe(false);
    expect(canTransition(S.PLACED, S.READY)).toBe(false);
    expect(canTransition(S.ACCEPTED, S.READY)).toBe(false);
    expect(canTransition(S.READY, S.PREPARING)).toBe(false);
    expect(canTransition(S.READY, S.PICKED_UP)).toBe(false); // must be ASSIGNED first
    expect(canTransition(S.PICKED_UP, S.READY)).toBe(false);
    expect(canTransition(S.PICKED_UP, S.CANCELLED)).toBe(false);
  });

  test('every status is covered by the transition and timestamp tables', () => {
    for (const s of C.ALL_ORDER_STATUSES) expect(C.ALLOWED_TRANSITIONS[s]).toBeDefined();
    for (const s of C.ALL_ORDER_STATUSES.filter((x) => x !== S.PLACED)) {
      expect(C.STATUS_TIMESTAMP_FIELD[s]).toBeDefined();
      expect(C.TRANSITION_ROLES[s].length).toBeGreaterThan(0);
    }
  });
});

describe('assertTransitionAllowed', () => {
  const run = (from, to, role) => () => assertTransitionAllowed({ from, to, role });
  const statusOf = (fn) => {
    try {
      fn();
      return 200;
    } catch (e) {
      return e.statusCode;
    }
  };

  test('canteen and admin may accept/reject/prepare/ready', () => {
    expect(statusOf(run(S.PLACED, S.ACCEPTED, TENANT_ROLES.CANTEEN))).toBe(200);
    expect(statusOf(run(S.PLACED, S.REJECTED, TENANT_ROLES.ADMIN))).toBe(200);
    expect(statusOf(run(S.ACCEPTED, S.PREPARING, TENANT_ROLES.CANTEEN))).toBe(200);
    expect(statusOf(run(S.PREPARING, S.READY, TENANT_ROLES.CANTEEN))).toBe(200);
  });

  test('wrong role -> 403 (checked before the transition validity)', () => {
    expect(statusOf(run(S.PLACED, S.ACCEPTED, TENANT_ROLES.STUDENT))).toBe(403);
    expect(statusOf(run(S.PLACED, S.ACCEPTED, TENANT_ROLES.DELIVERY))).toBe(403);
    expect(statusOf(run(S.READY, S.PICKED_UP, TENANT_ROLES.CANTEEN))).toBe(403);
    expect(statusOf(run(S.PICKED_UP, S.DELIVERED, TENANT_ROLES.ADMIN))).toBe(403);
    // even an impossible transition is 403 for the wrong role, not 409
    expect(statusOf(run(S.DELIVERED, S.ACCEPTED, TENANT_ROLES.STUDENT))).toBe(403);
  });

  test('right role, impossible move -> 409', () => {
    expect(statusOf(run(S.PLACED, S.READY, TENANT_ROLES.CANTEEN))).toBe(409);
    expect(statusOf(run(S.ACCEPTED, S.ACCEPTED, TENANT_ROLES.CANTEEN))).toBe(409);
    expect(statusOf(run(S.DELIVERED, S.CANCELLED, TENANT_ROLES.ADMIN))).toBe(409);
    expect(statusOf(run(S.READY, S.DELIVERED, TENANT_ROLES.DELIVERY))).toBe(409);
    expect(statusOf(run(S.ASSIGNED, S.DELIVERED, TENANT_ROLES.DELIVERY))).toBe(409);
  });

  test('unknown status -> 400', () => {
    expect(statusOf(run(S.PLACED, 'FLYING', TENANT_ROLES.CANTEEN))).toBe(400);
  });

  test('only canteen/admin may set ASSIGNED, and only from READY', () => {
    expect(statusOf(run(S.READY, S.ASSIGNED, TENANT_ROLES.CANTEEN))).toBe(200);
    expect(statusOf(run(S.READY, S.ASSIGNED, TENANT_ROLES.ADMIN))).toBe(200);
    expect(statusOf(run(S.READY, S.ASSIGNED, TENANT_ROLES.DELIVERY))).toBe(403);
    expect(statusOf(run(S.READY, S.ASSIGNED, TENANT_ROLES.STUDENT))).toBe(403);
    expect(statusOf(run(S.PREPARING, S.ASSIGNED, TENANT_ROLES.CANTEEN))).toBe(409);
  });

  test('delivery drives only pickup and delivery', () => {
    expect(statusOf(run(S.ASSIGNED, S.PICKED_UP, TENANT_ROLES.DELIVERY))).toBe(200);
    expect(statusOf(run(S.READY, S.PICKED_UP, TENANT_ROLES.DELIVERY))).toBe(409);
    expect(statusOf(run(S.PICKED_UP, S.DELIVERED, TENANT_ROLES.DELIVERY))).toBe(200);
    expect(statusOf(run(S.READY, S.CANCELLED, TENANT_ROLES.DELIVERY))).toBe(403);
  });
});
