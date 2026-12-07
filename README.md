# ESTIA Backend

Shared backend for the ESTIA college canteen app: authentication, multi-college
(tenant) isolation, menu, orders, canteen/admin tools, delivery, notifications
and reports. **One Express server, one MongoDB database, one `Order` model** —
used by all four team members' modules.

- Full endpoint reference with JSON examples, roles, order lifecycle and
  per-teammate API list: **[API_CONTRACT.md](API_CONTRACT.md)**
- Collections, fields and relationships: **[DATABASE_SCHEMA.md](DATABASE_SCHEMA.md)**
- What was tested, and how: **[TEST_RESULTS.md](TEST_RESULTS.md)**

## Run it locally

Requirements: Node.js 18+ and MongoDB. A replica set (including Atlas) is
required for transactional order writes in production and for admin user
mutations. Standalone MongoDB remains usable for local order-flow development.

```bash
npm install
cp .env.example .env          # then edit .env (see below)
npm run dev                   # auto-reload;   or: npm start
```

Server: `http://localhost:5000` · health check: `GET /health`.

Minimum `.env`:

```
MONGO_URI=mongodb://127.0.0.1:27017/estia?replicaSet=rs0
JWT_ACCESS_SECRET=<random string, at least 64 characters for production>
```
Generate a secret: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
Full list of variables: [.env.example](.env.example). Start a local single-node
replica set for transaction-backed flows:
```bash
docker run -d -p 27017:27017 --name estia-mongo mongo:7 --replSet rs0 --bind_ip_all
docker exec estia-mongo mongosh --eval "rs.initiate()"
```

In production, both `MONGO_URI` and `JWT_ACCESS_SECRET` must be explicitly set;
the JWT secret must be at least 64 characters. The example file leaves
credentials blank intentionally. Local development may use the documented
localhost MongoDB fallback, but do not use demo or development credentials in
production.

### Get data to play with (development only)
```bash
npm run seed:demo             # DEMO college + one user per role + sample menu
```
Logins (password for all `Demo@12345`): `student@demo.estia`, `teacher@demo.estia`,
`admin@demo.estia`, `canteen@demo.estia`, `delivery@demo.estia`.
New students can self-register with college code `DEMO`.

Production-style bootstrap (platform admin → college → college admin):
```bash
npm run seed:platform-admin   # reads PLATFORM_ADMIN_EMAIL / PASSWORD from .env
# then POST /api/platform/colleges and POST /api/platform/colleges/:id/admin
```

### Try the whole flow with curl
```bash
B=http://localhost:5000
tok() { curl -s $B/api/auth/login -H 'Content-Type: application/json' -d "{\"email\":\"$1@demo.estia\",\"password\":\"Demo@12345\"}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken'; }
S=$(tok student); C=$(tok canteen); D=$(tok delivery)

FOOD=$(curl -s $B/api/foods -H "Authorization: Bearer $S" | node -pe 'JSON.parse(require("fs").readFileSync(0)).foods[0]._id')
ORDER=$(curl -s $B/api/orders -H "Authorization: Bearer $S" -H 'Content-Type: application/json' \
  -d "{\"items\":[{\"foodId\":\"$FOOD\",\"quantity\":2}],\"location\":{\"kind\":\"lab\",\"name\":\"Lab 3\"}}" | node -pe 'JSON.parse(require("fs").readFileSync(0)).order._id')

curl -s -X POST $B/api/canteen/orders/$ORDER/accept    -H "Authorization: Bearer $C"
curl -s -X POST $B/api/canteen/orders/$ORDER/preparing -H "Authorization: Bearer $C"
DRIVER=$(curl -s $B/api/canteen/delivery-staff -H "Authorization: Bearer $C" | node -pe 'JSON.parse(require("fs").readFileSync(0)).deliveryStaff[0].id')
curl -s -X POST $B/api/canteen/orders/$ORDER/ready     -H "Authorization: Bearer $C"
curl -s -X POST $B/api/orders/$ORDER/assign -H "Authorization: Bearer $C" -H 'Content-Type: application/json' -d "{\"deliveryPersonId\":\"$DRIVER\"}"
curl -s -X POST $B/api/delivery/orders/$ORDER/pickup   -H "Authorization: Bearer $D"
curl -s -X POST $B/api/delivery/orders/$ORDER/deliver  -H "Authorization: Bearer $D"
curl -s $B/api/canteen/dashboard -H "Authorization: Bearer $C"
```

## Tests
```bash
npm test            # everything (jest + supertest + in-memory MongoDB, no setup needed)
npm run test:unit   # fast pure-logic tests only (no database)
```
`mongodb-memory-server` downloads a MongoDB binary the first time (needs internet once).
Tests never touch your real database.

## Project layout
```
src/
  app.js, server.js
  config/      env.js · db.js · roles.js · constants.js (ORDER STATUSES, transitions, limits)
  middleware/  authenticate (also builds req.tenant) · authorize (RBAC) · errorHandler
  models/      College User RefreshToken Notice | FoodCategory Food Order OrderStatusHistory Notification Counter
  controllers/ auth platform user notice | category food order canteen delivery notification
  services/    orderService (create / transition / assign) · notificationService · reportService
  routes/      one file per resource
  utils/       tenantScope · validate · pagination · money · businessTime · statusMachine · ApiError
  scripts/     seedPlatformAdmin · seedDemo
tests/         unit/ (pure logic) + integration suites
```

## Architecture rules (do not break these)
1. **One `Order` model.** Student, canteen and delivery modules all read/write it through the shared APIs. No module-specific order collections.
2. **Tenant isolation.** Every tenant-owned model uses `withTenantScope`; controllers/services only call `Model.scoped*(req.tenant.collegeId, …)`. `collegeId` is never read from a request body/query/param.
3. **One status change path.** Every status change goes through `orderService.transitionOrder`, which validates role + transition (`config/constants.js`), updates atomically (compare-and-set on the current status), writes an `OrderStatusHistory` row and creates notifications.
4. **Server-side money.** Prices are stored as integer paise; order totals are computed from database prices only.
5. **Use the shared constants.** Import statuses from `src/config/constants.js`; frontends read `GET /api/meta/constants`.

## Known limits / design notes
- Notifications are in-app records fetched by polling; there is no push/websocket.
- A delivery assignment cannot be changed once made (a second assign returns 409). Cancel & re-place, or extend `assignDelivery` with a reassign action if you need it.
- Order/history writes use MongoDB transactions on replica sets or sharded clusters. Standalone development uses compensating writes; production order writes fail closed without transaction support.
- Admin user mutations and audit records require transaction support. Configure a replica set for user activation, deactivation, and edits.
- `GET /api/users` preserves the legacy unpaginated response when called without pagination parameters; the admin UI uses `page` and `limit`.
- `GET /api/notices` is not paginated (unchanged from v2).
