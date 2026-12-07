# Test Results (v3.1) — honest status

## Read this first

This release was finished in a sandbox with **no network access**. `npm install`
could not download `express`, `mongoose`, `jest`, `eslint`, `supertest`,
`mongodb-memory-server`, etc., and no MongoDB binary was available. So:

| Check | Status |
|---|---|
| Pure-logic unit tests (`tests/unit/*`: status machine, money, business time, validators — 33 tests) | **Executed and passing**, using a minimal jest-compatible shim (real jest was not installable) |
| `node --check` syntax check of every file in `src/` and `tests/` | **Passing** |
| `npm install` | **NOT executed successfully** (no network). `package-lock.json` could not be generated |
| `npm test` (jest integration suites: auth, refresh tokens, RBAC, tenant isolation, menu, orders, workflow, dashboard, `assignContract`) | **NOT executed.** Written/updated but unverified |
| `npm run lint` (ESLint config added in `.eslintrc.json`) | **NOT executed.** Only a crude unused-import scan was done |
| Real MongoDB connection / index build | **NOT verified** |

I am not claiming the integration suites or lint pass. Run these on your machine:

```bash
npm install          # also creates package-lock.json - commit it
npm test
npm run lint         # fix anything it reports (npm run lint:fix handles style issues)
```

If something fails, the failing assertion will point at the cause.

## What changed in the tests for v3.1

- `ASSIGNED` added to the workflow; assignment now only works from `READY`.
  Existing tests in `orderWorkflow`, `dashboard`, `tenantIsolationCanteen` and
  `unit/statusMachine` were updated to assign **after** `ready` and to use
  `POST /api/orders/:id/assign` with `deliveryPersonId`.
- `orders.test.js`: location assertion relaxed to `toMatchObject` (new fields).
- New `tests/assignContract.test.js`: assign contract (READY only, no duplicates,
  RBAC, same-college, legacy alias), delivery dashboard, pickup/deliver,
  location structure, `PATCH /api/auth/me`, change-password (refresh tokens
  revoked), sales/food reports (DELIVERED only, tenant-scoped, validation).
