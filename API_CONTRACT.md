# ESTIA Backend — API Contract & Architecture (v3.1)

Single shared backend, single MongoDB database, one `Order` model used by all
four team members' modules. Base URL (local): `http://localhost:5000`.

---------------------------------------------------------------------
## 0. Conventions (read this first — applies to EVERY endpoint)

**Auth header** (all endpoints except the ones marked *public*):
`Authorization: Bearer <accessToken>`

**Content type**: `application/json` for every request body.

**Success envelope**: always `{ "success": true, ...payload }`.

**Error envelope**: always
```json
{ "success": false, "message": "Validation failed",
  "details": [ { "field": "items[0].quantity", "message": "quantity must be between 1 and 20" } ] }
```
(`details` appears only for validation / unique-conflict errors.)

| HTTP | Meaning in this API |
|------|---------------------|
| 400 | Validation failed / malformed id / malformed JSON / unknown filter value |
| 401 | Missing, invalid or expired access token; bad credentials |
| 403 | Authenticated, but this **role** may never call this endpoint (RBAC) |
| 404 | Not found **or not yours / not in your college** (deliberately indistinguishable) |
| 409 | Valid request, but conflicts with current state: invalid status transition, duplicate assignment, duplicate name/email, item unavailable, concurrent modification |
| 413 | Body > 1 MB |
| 429 | Auth rate limit hit |
| 503 | Database unavailable — retry |
| 500 | Unexpected server error (message is always generic) |

**Ids**: Mongo ObjectIds as 24-char hex strings. New models return both `_id`
and `id` (same value). Legacy models (`notices`, `users`) keep their original
shape (`_id` for notices, `id` for users).

**Money**: all amounts in API requests/responses are **rupees** (JSON numbers,
max 2 decimals, e.g. `49.5`). Internally stored as integer paise so totals are
exact. The client **never sends** a total or a unit price on an order.

**Dates**: ISO-8601 UTC strings (`"2026-03-10T06:30:00.000Z"`). "Today" in
reports means the **Asia/Kolkata** day (00:00–24:00 IST).

**Pagination** (every list that says *paginated*): `?page=1&limit=20`
(`limit` 1–100, default 20). Response adds
`"pagination": { "page": 1, "limit": 20, "total": 45, "totalPages": 3 }`.
Invalid values return 400 (never silently coerced).

**Tenant**: you never send a `collegeId`. It is taken from your account.
Anything `college`/`collegeId` in a body is ignored.

---------------------------------------------------------------------
## 1. College / Tenant model

`College` (`src/models/College.js`) is the tenant. Fields: `name`, unique
`code` (e.g. `MIT-PUNE`), `address`, `isActive`.

Every `User` has a required, immutable `college` reference
(`src/models/User.js`). A user belongs to exactly one college for the
lifetime of the account — there is no API surface that changes a user's
`college` after creation.

`code` is the **only** thing ever supplied by a client to pick a college
(at public registration). It is a lookup key, never an authorization token
— resolving `code -> College` just tells the register endpoint which
college to attach the new student to; it grants no access by itself.

## 2. Auth flow & endpoints (existing — unchanged contract, stricter validation)

**Access token** — short-lived JWT (default 15m). Payload
`{ sub, role, collegeId, platformRole }` is only a hint; every request
re-loads the user from MongoDB and builds `req.tenant` from that fresh record.

**Refresh token** — opaque random 48-byte value (not a JWT), 30 days, hashed at rest (§6).

New in v3: every body field is type-checked. Non-string values, malformed
emails, passwords < 8 or > 128 chars, objects like `{"$ne": null}` return
`400` with field details (previously some of these produced `500`).

### POST /api/auth/register  (public)
Creates a **student** in the college identified by `collegeCode`. Requires a Firebase email/password ID token. If the Firebase email is not verified yet, the account is created without issuing session tokens.
```json
// request
{ "name": "Aarav Shah", "email": "aarav@example.com", "password": "Password123!", "collegeCode": "DEMO", "firebaseIdToken": "<Firebase ID token>" }
// 201
{ "success": true,
  "user": { "id": "665f...", "name": "Aarav Shah", "email": "aarav@example.com", "role": "student",
            "college": "665e...", "isActive": true, "emailVerified": true, "createdAt": "2026-03-10T06:30:00.000Z" },
  "accessToken": "eyJ...", "refreshToken": "9f2c...", "family": "ab12..." }
// 202 when verification is required
{ "success": true, "verificationRequired": true, "message": "Check your inbox and verify your email before signing in." }
```
Errors: 400 validation / unknown college code · 401 invalid Firebase identity or email mismatch · 409 email already registered. Accounts with unverified emails are blocked from login and authenticated endpoints. Admin-created staff retain the verified default.

### POST /api/auth/email/verify  (public, rate-limited)
Verifies the Firebase email-verification ID token for an existing password-linked ESTIA account. Issues a session after verification unless the student is awaiting college approval.
```json
{ "idToken": "<Firebase ID token with email_verified=true>" }
```

### POST /api/auth/login  (public)
```json
{ "email": "aarav@example.com", "password": "Password123!" }
// 200 -> { "success": true, "user": {...}, "accessToken": "eyJ...", "refreshToken": "9f2c...", "family": "ab12..." }
```
Errors: 400 · 401 `Invalid email or password` / deactivated account or college.

### POST /api/auth/firebase/login  (public, rate-limited)
Verifies a Firebase ID token, then logs in only an ESTIA account that has already linked that Firebase identity and provider. This endpoint never creates an ESTIA account and ignores client-supplied roles.
```json
{ "provider": "google", "idToken": "<Firebase ID token>" }
// provider is "google"
// 200 -> same user/accessToken/refreshToken response as /api/auth/login
```
Errors: 400 invalid request · 401 invalid, unlinked, inactive or provider-mismatched identity · 503 Firebase configuration/provider unavailable.

### GET /api/auth/firebase/methods  (any logged-in user)
Returns only the current account's linked-method flags:
`{ "success": true, "methods": { "google": true } }`.

### POST /api/auth/firebase/link  (any logged-in user, rate-limited)
Links a verified Firebase identity to the current account. Requires both the existing ESTIA session and the provider ID token. A provider identity or verified Google email already owned by another ESTIA account is rejected; retries of the same link are safe.
```json
{ "provider": "google", "idToken": "<Firebase ID token>" }
// 200 -> { "success": true, "methods": { "google": true } }
```
This endpoint never accepts or changes `role`, email, college or password.

### POST /api/auth/refresh  (public — authenticated by the refresh token)
```json
{ "refreshToken": "9f2c..." }
// 200 -> { "success": true, "accessToken": "eyJ...", "refreshToken": "new..." }   (old token is now dead)
```
Errors: 400 missing/not a string · 401 invalid, already used (family revoked), expired.
**Store the NEW refresh token every time. Do not send two refreshes at once.**

### POST /api/auth/logout  (public)  `{ "refreshToken": "..." }` -> `{ "success": true, "message": "Logged out" }`
### POST /api/auth/logout-all  (any logged-in user) -> `{ "success": true, "message": "All sessions revoked" }`
### GET /api/auth/me  (any logged-in user) -> `{ "success": true, "user": { ... } }`
### POST /api/auth/push-token  (any logged-in user) `{ "token": "<FCM device token>" }` → `{ "success": true }`
### DELETE /api/auth/push-token  (any logged-in user) `{ "token": "<FCM device token>" }` → `{ "success": true }`
Push tokens are stored only on the authenticated user's tenant-scoped User record and are never returned by user APIs.
Native Android delivery requires the matching Firebase project's `google-services.json` in `app/android/app/` (do not commit it); the backend requires `FIREBASE_PROJECT_ID` and Firebase Application Default Credentials to send FCM messages.

### POST /api/auth/staff  (role: admin) — create teacher/admin/canteen/delivery in the admin's OWN college
```json
{ "name": "Ravi Kumar", "email": "ravi@canteen.com", "password": "Password123!", "role": "delivery" }
// 201 -> { "success": true, "user": { "id": "...", "role": "delivery", "college": "<admin's college>", ... } }
```
`role` ∈ `teacher | admin | canteen | delivery`. 409 duplicate email.

### Platform (platform admin only) and legacy resources
`POST /api/platform/colleges` `{ "name", "code", "address?" }` · `GET /api/platform/colleges` ·
`POST /api/platform/colleges/:collegeId/admin` `{ "name", "email", "password" }` ·
`GET/POST/PUT/DELETE /api/notices[/:id]`.

### Tenant admin user management (admin, own college only)
`GET /api/users?role=&status=active|inactive&search=&page=&limit=` returns safe user summaries and pagination.
`GET /api/users/:id` returns one safe user summary; cross-college IDs return 404.
`GET /api/users/:id/audit?page=&limit=` returns the target's tenant-scoped administrative change history.
`PATCH /api/users/:id` accepts only `{ "name"?, "email"?, "role"? }`.
`PATCH /api/users/:id/status` accepts only `{ "isActive": boolean }`.
Admins cannot change their own role, edit platform-admin accounts, or deactivate/demote the last active admin.
Administrative mutations and their audit records are committed together; MongoDB transaction support is required.
`POST /api/auth/staff` creation is also recorded in the user audit history (passwords are never logged).

## 3. Tenant isolation ("real", not cosmetic)

Mechanism lives in `src/utils/tenantScope.js`, applied to tenant-owned
schemas via `withTenantScope(schema)` (see `src/models/Notice.js` — the
reference example). It attaches:

- `Model.scopedFind(collegeId, filter, ...)`
- `Model.scopedFindOne(collegeId, filter, ...)`
- `Model.scopedFindById(collegeId, id, ...)`
- `Model.scopedCreate(collegeId, data)` — overwrites any `college` field in `data`
- `Model.scopedUpdateById(collegeId, id, update)` — strips any `college` field from `update`
- `Model.scopedDeleteById(collegeId, id)`
- `Model.scopedCount(collegeId, filter)`

Every one of these **requires** `collegeId` and throws if it is missing —
so an unscoped, accidentally-global query cannot happen silently. Every
controller in this codebase calls these with `req.tenant.collegeId`
(resolved by `authenticate` from the DB), never a client-supplied value.

**Why id-changing can't leak data**: `scopedFindById` filters by `{ _id:
id, college: collegeId }` in a single query. If `id` belongs to another
college, nothing matches — the caller gets exactly the same `404` they'd
get for a nonexistent id. There is no way to distinguish "wrong id" from
"right id, wrong tenant" from outside the system.

**Why collegeId spoofing can't work**: no controller ever reads
`req.body.collegeId` / `req.query.collegeId` / `req.params.collegeId` as an
authorization input. `scopedCreate`/`scopedUpdateById` additionally
strip/overwrite any `college` field the client tries to sneak into the
payload, so even a resource-creation call that echoes a spoofed
`collegeId` back in its own body still gets created under the caller's
real tenant. See `tests/tenantIsolation.test.js` and the "collegeId
spoofing" tests in `tests/auth.test.js`.

**Statics available on every tenant-owned model** (added in v3 for the order
workflow): `scopedFindOneAndUpdate(collegeId, filter, update, options)` (atomic
compare-and-set, strips any `college` key), `scopedUpdateMany(...)` and
`scopedAggregate(collegeId, pipeline)` (always prepends the tenant `$match`
with a real ObjectId). Models using `withTenantScope`: `User`, `Notice`,
`FoodCategory`, `Food`, `Order`, `OrderStatusHistory`, `Notification`,
`Counter`.

## 4. RBAC

Tenant-scoped roles: `student`, `teacher`, `admin`, `canteen`, `delivery`
(`src/config/roles.js`). `authorize(...roles)` middleware
(`src/middleware/authorize.js`) checks `req.user.role` against an allow-list
per route.

RBAC and tenant isolation are **two independent, composable checks** — a
request must clear both:
1. `authorize(...)` — is this role allowed to perform this *kind* of action at all?
2. The controller's use of `scoped*` — is the *target data* inside the caller's own tenant?

"College A admin" and "College B admin" both pass `authorize('admin')` —
that alone proves nothing about *whose* data they can touch. What stops a
College A admin from modifying College B's data is that every query they
run is additionally scoped to `req.tenant.collegeId`, which for a College A
admin is always College A's id. There is no special case anywhere that
lets a tenant-scoped `admin` bypass its own tenant's scoping.

`platformRole` is a **separate dimension**, deliberately not part of the
`role` enum, gated by `requirePlatformAdmin` middleware. Ordinary admins
(of any college) fail this check — platform-wide routes
(`/api/platform/*`) are reachable only by an account explicitly flagged
`platformRole: 'platform_admin'`, which nothing in the HTTP API can ever
set (see §5 and `src/scripts/seedPlatformAdmin.js`).

## 5. Registration rules

- `POST /api/auth/register` is the only unauthenticated account-creation
  route. It hard-codes `role: 'student'` server-side — any `role` or
  `platformRole` field in the request body is simply never read by that
  handler, so no payload can self-elevate.
- Privileged roles (`teacher`, `admin`, `canteen`, `delivery`) can only be
  created by an authenticated, tenant-scoped `admin` via `POST
  /api/auth/staff`, and always land in **that admin's own college**
  (`req.tenant.collegeId`), never a college supplied in the body.
- A brand-new college's *first* admin is created by a platform admin via
  `POST /api/platform/colleges/:collegeId/admin` — this is the one
  necessarily-cross-tenant bootstrap step, gated by `requirePlatformAdmin`.
- `platformRole` itself is never settable via any HTTP route at all — the
  only way to grant it is `src/scripts/seedPlatformAdmin.js`, a CLI script
  run with direct database/deploy access.

## 6. Refresh-token security

- `RefreshToken.tokenHash` stores `SHA-256(rawToken)` only — the raw value is
  returned to the client exactly once, at issuance/rotation.
- **Rotation is atomic (v3 fix).** `POST /api/auth/refresh` claims the presented
  token with ONE compare-and-set (`revokedAt: null -> now`). Of N simultaneous
  requests carrying the same token, exactly one receives a new pair; the rest
  get `401`. (Previously a read-then-write race let several concurrent
  requests each mint a token, forking the session.) If minting the replacement
  fails after the claim, the old token is restored so the user is not logged
  out by a server-side hiccup.
- **Reuse detection**: presenting an already-revoked/rotated/expired token
  revokes the entire `family`, forcing a fresh login on every device in it.
  Consequence for frontends: **never fire two refresh calls in parallel** with
  the same refresh token — serialise them (one in-flight refresh promise that
  every 401-retry awaits).
- `POST /api/auth/logout` revokes one token; `POST /api/auth/logout-all`
  revokes every active token for the caller.
- A TTL index on `expiresAt` garbage-collects expired token documents.

## 7. Indexes / uniqueness

| Collection | Index | Purpose |
|---|---|---|
| College | `{code}` unique | tenant id |
| User | `{email}` unique; `{college, role}`; `{college, role, isActive}` | login; delivery-staff lookup |
| RefreshToken | `{tokenHash}` unique; `{expiresAt}` TTL; `user`, `college`, `family` | rotation |
| Notice | `{college, createdAt:-1}` | list |
| FoodCategory | `{college, nameKey}` unique; `{college, sortOrder, name}` | per-college unique name |
| Food | `{college, nameKey}` unique; `{college, category, isAvailable}`; `{college, isAvailable, createdAt:-1}` | menu list/filter |
| Order | `{college, orderNumber}` unique; `{college, customer, createdAt:-1}`; `{college, status, createdAt:-1}`; `{college, assignedDelivery, status, createdAt:-1}`; `{college, createdAt:-1}`; `{college, status, deliveredAt:-1}` | my orders; canteen queues; delivery lists; today's orders; revenue |
| OrderStatusHistory | `{college, order, createdAt}` | order timeline |
| Notification | `{college, recipient, createdAt:-1}`; `{college, recipient, isRead, createdAt:-1}` | inbox / unread |
| Counter | `{college, key}` unique | atomic order numbers |

`User.email` stays globally unique (login needs only email + password).

---------------------------------------------------------------------
## 8. Constants, status lifecycle, permissions

Machine-readable copy: `GET /api/meta/constants` (public). **Never hard-code
status strings differently from these.**

### Order statuses
| Status | Meaning | Terminal |
|---|---|---|
| `PLACED` | Student/teacher placed it; waiting for canteen | no |
| `ACCEPTED` | Canteen accepted | no |
| `REJECTED` | Canteen rejected (reason required) | **yes** |
| `PREPARING` | Food being prepared | no |
| `READY` | Food ready; waiting for a delivery person to be assigned | no |
| `ASSIGNED` | Canteen/admin assigned a delivery person (only possible from READY) | no |
| `PICKED_UP` | Delivery person collected it | no |
| `DELIVERED` | Handed to customer | **yes** |
| `CANCELLED` | Cancelled by customer or staff | **yes** |

Groupings used by reports: **pending** = `PLACED` · **active** = `ACCEPTED, PREPARING, READY, ASSIGNED, PICKED_UP` · **completed** = `DELIVERED`.

### Lifecycle & who may perform each step
```
PLACED --accept--> ACCEPTED --preparing--> PREPARING --ready--> READY --assign--> ASSIGNED --pickup--> PICKED_UP --deliver--> DELIVERED
  |  \--reject--> REJECTED
  \-----------cancel-----------> CANCELLED   (also from ACCEPTED, PREPARING, READY, ASSIGNED — staff only)
```
| Transition | Allowed role | Extra rule |
|---|---|---|
| PLACED → ACCEPTED | canteen, admin | |
| PLACED → REJECTED | canteen, admin | `reason` required |
| ACCEPTED → PREPARING | canteen, admin | |
| PREPARING → READY | canteen, admin | |
| READY → ASSIGNED | canteen, admin | via `POST /api/orders/:orderId/assign` only |
| ASSIGNED → PICKED_UP | delivery | only the **assigned** delivery person |
| PICKED_UP → DELIVERED | delivery | only the **assigned** delivery person |
| PLACED → CANCELLED | the customer who placed it, canteen, admin | |
| ACCEPTED/PREPARING/READY/ASSIGNED → CANCELLED | canteen, admin only | customer gets 409 |
| anything else | — | **409** |

Check order inside the server: not your order → **404**; wrong role → **403**; impossible move → **409**; lost a race → **409**.

### Role permission matrix
| Capability | student | teacher | canteen | admin | delivery |
|---|:-:|:-:|:-:|:-:|:-:|
| Read categories, read **available** foods | ✔ | ✔ | ✔ | ✔ | ✔ |
| Read unavailable foods / filter `available` | | | ✔ | ✔ | |
| Create/update/delete food & categories, toggle availability | | | ✔ | ✔ | |
| Place order, list **my** orders | ✔ | ✔ | | | |
| View an order | own | own | any in college | any in college | only if assigned to me |
| Cancel order | own, while PLACED | own, while PLACED | PLACED…READY | PLACED…READY | |
| Accept / reject / preparing / ready | | | ✔ | ✔ | |
| Assign delivery person, list delivery staff | | | ✔ | ✔ | |
| Dashboard, order queues | | | ✔ | ✔ | |
| My assignments, pickup, deliver, delivery history | | | | | ✔ |
| Own notifications | ✔ | ✔ | ✔ | ✔ | ✔ |

### Notification types
`ORDER_ACCEPTED`, `ORDER_REJECTED`, `ORDER_PREPARING`, `ORDER_READY`, `DELIVERY_ASSIGNED`, `ORDER_PICKED_UP`, `ORDER_DELIVERED`, `ORDER_CANCELLED`.

| Event | Recipients |
|---|---|
| accepted / rejected / preparing / ready / picked up / delivered | the customer |
| delivery assigned | the delivery person **and** the customer |
| cancelled by staff | the customer, and the assigned delivery person (if any) |
| cancelled by the customer themself | nobody (they just did it) |

### Location (lab / room selection)
`location: { "kind": "lab" | "room", "name": "Lab 3", "notes": "Back door" }` — `kind` and `name` required, `notes` optional (≤ 200 chars).

### Limits
Max 25 distinct items per order · quantity 1–20 per item (after merging duplicate lines) · order total ≤ ₹50,000 · food price ≤ ₹10,000.

---------------------------------------------------------------------
## 9. Order object (the shared contract)

```json
{
  "_id": "6650a1b2c3d4e5f6a7b8c9d0", "id": "6650a1b2c3d4e5f6a7b8c9d0",
  "college": "665e00000000000000000001",
  "orderNumber": "ORD-000042",
  "customer": { "_id": "665f...", "name": "Aarav Shah", "role": "student" },
  "items": [
    { "food": "6650...", "name": "Veg Sandwich", "quantity": 2, "unitPrice": 49.5,  "lineTotal": 99 },
    { "food": "6651...", "name": "Biryani",      "quantity": 3, "unitPrice": 120.25, "lineTotal": 360.75 }
  ],
  "itemCount": 5,
  "totalAmount": 459.75,
  "paymentMethod": "COUNTER",
  "estimatedReadyAt": "2026-03-10T06:40:00.000Z",
  "location": { "building": "Main Block", "floor": "2", "room": "Lab 3", "kind": "lab", "name": "Lab 3", "notes": "Knock twice", "instructions": "Knock twice" },
  "notes": "Less spicy please",
  "status": "PLACED",
  "statusUpdatedAt": "2026-03-10T06:30:00.000Z",
  "pickupCode": "4821",
  "rating": null,
  "assignedDelivery": null,
  "assignedAt": null,
  "assignedBy": null,
  "acceptedAt": null, "rejectedAt": null, "preparingAt": null, "readyAt": null,
  "pickedUpAt": null, "deliveredAt": null, "cancelledAt": null,
  "rejectionReason": "", "cancellationReason": "", "cancelledBy": null,
  "createdAt": "2026-03-10T06:30:00.000Z", "updatedAt": "2026-03-10T06:30:00.000Z"
}
```
Once assigned: `"assignedDelivery": { "_id": "...", "name": "Ravi Kumar" }`, `"assignedBy": { "_id": "...", "name": "Canteen User" }`, `"assignedAt": "..."`.
`items[].name` and `unitPrice` are a **snapshot** taken at order time — later menu edits or deletions never change an existing order. `customer` / `assignedDelivery` / `assignedBy` expose only `_id`, `name` (and `role` for customer) — never email.

**Status history row** (`GET /api/orders/:id/history`):
```json
{ "_id": "...", "id": "...", "college": "...", "order": "6650...",
  "previousStatus": "PLACED", "newStatus": "ACCEPTED",
  "updatedBy": "665f...", "updatedByRole": "canteen",
  "reason": "", "timestamp": "2026-03-10T06:31:10.000Z", "createdAt": "2026-03-10T06:31:10.000Z" }
```
The first row of every order has `previousStatus: null, newStatus: "PLACED"`.

---------------------------------------------------------------------
## 10. Menu & food APIs

### GET /api/meta/constants  (public)
Returns `{ success, constants: { roles, orderStatuses, terminalStatuses, activeStatuses, allowedTransitions, transitionRoles, locationKinds, notificationTypes, limits, timezone } }`.

### GET /api/categories  (any role)
```json
{ "success": true, "categories": [ { "_id": "...", "id": "...", "college": "...", "name": "Snacks", "sortOrder": 0, "createdAt": "...", "updatedAt": "..." } ] }
```
### POST /api/categories  (canteen, admin)
`{ "name": "Beverages", "sortOrder": 2 }` → **201** `{ "success": true, "category": {...} }` · 409 duplicate name in this college (case-insensitive).
### PUT /api/categories/:id  (canteen, admin)  `{ "name"?, "sortOrder"? }` (≥ 1 field) → `{ success, category }`
### DELETE /api/categories/:id  (canteen, admin) → `{ "success": true, "message": "Category deleted" }` · **409** while foods still use it.

### GET /api/foods  (any role) — paginated
Query: `search` (name/description, case-insensitive, literal text) · `categoryId` · `available=true|false` (**staff only**) · `sort=newest|oldest|price_asc|price_desc|name` · `page` · `limit`. Students can see unavailable items marked `isAvailable: false`; order creation still rejects sold-out items.
```json
{ "success": true,
  "foods": [ { "_id": "6650...", "id": "6650...", "college": "...", "name": "Veg Sandwich", "description": "Grilled",
               "price": 49.5, "image": "https://cdn.example.com/s.jpg", "category": { "_id": "...", "name": "Snacks" },
               "isAvailable": true, "isLowStock": false, "prepTimeMinutes": 10,
               "createdBy": "...", "createdAt": "...", "updatedAt": "..." } ],
  "pagination": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 } }
```
### GET /api/foods/:id  (any role) → `{ success, food }` · 404 if missing or other college.
### POST /api/foods  (canteen, admin)
```json
{ "name": "Veg Sandwich", "description": "Grilled", "price": 49.5, "image": "https://cdn.example.com/s.jpg",
  "categoryId": "665f...", "isAvailable": true, "isLowStock": false, "prepTimeMinutes": 10 }
```
Required: `name` (≤100), `price` (> 0, ≤ 10000, ≤ 2 decimals; number or numeric string), `categoryId` (must exist in your college). Optional: `description` (≤500), `image` (http(s) URL or `/path`), `isAvailable` (default true), `isLowStock` (default false; manual staff flag), `prepTimeMinutes` (1–240, default 10).
→ **201** `{ success, food }` · 400 field errors · 409 duplicate name in college.
### PUT /api/foods/:id  (canteen, admin) — send only changed fields (≥ 1) → `{ success, food }`. `"description": ""` / `"image": ""` clear them.
### PATCH /api/foods/:id/availability  (canteen, admin) `{ "isAvailable": false }` → `{ success, food }`
### DELETE /api/foods/:id  (canteen, admin) → `{ "success": true, "message": "Food deleted" }` (existing orders keep their snapshot)

---------------------------------------------------------------------
## 11. Order APIs (student / teacher side; also readable by staff & assigned delivery)

### POST /api/orders  (student, teacher)
Required header: `Idempotency-Key` (8–128 characters; letters, numbers, `.`, `_`, `:` or `-`).
Reuse the same key and identical order payload when retrying an uncertain request. Keys are bound to the authenticated user; reuse by another user or with a different payload returns **409**.
```json
{ "items": [ { "foodId": "6650...", "quantity": 2 }, { "foodId": "6651...", "quantity": 3 } ],
  "location": { "kind": "lab", "name": "Lab 3", "notes": "Back door" },
"notes": "Less spicy please", "paymentMethod": "COUNTER" }
```
`paymentMethod` is optional (`COUNTER` default; `UPI` is a recorded choice, not a payment processor). → **201** `{ "success": true, "order": <Order> }` with `status: "PLACED"`, server-computed `totalAmount`, price snapshot, next `orderNumber`, student-only 4-digit `pickupCode`, and `estimatedReadyAt` based on the longest item's prep time. A closed canteen returns **409**. Existing identical idempotent retries remain valid if the canteen closes after placement.
Duplicate `foodId` lines are merged. Errors: 400 (validation, unknown food) · **409** `Not available right now: <names>` · 403 other roles.
Order and initial history creation, and later order status/history changes, use MongoDB transactions on replica-set or sharded deployments. Standalone development MongoDB uses compensating writes for order history.

### GET /api/orders/my  (student, teacher) — paginated, newest first
Query: `status` (any order status), `page`, `limit` → `{ success, orders: [<Order>], pagination }`

### GET /api/orders/:id
Student/teacher → only their own · canteen/admin → any order in their college · delivery → only if assigned to them. Otherwise **404**.
→ `{ "success": true, "order": <Order> }`. `pickupCode` is included only for the owning student/teacher while the order is active (not delivered, rejected or cancelled); it is never exposed to staff or delivery.

### GET /api/orders/:id/history   (same visibility)
→ `{ "success": true, "history": [ <history rows, oldest first> ] }`

### POST /api/orders/:id/cancel  (student, teacher, canteen, admin)
`{ "reason": "Changed my mind" }` (optional, ≤ 300) → `{ success, order }` with `status: "CANCELLED"`.
Customer: own order, only while `PLACED`, else **409**. Staff: `PLACED`…`ASSIGNED`. Delivery: 403.

### POST /api/orders/:id/rating  (student, teacher)
`{ "stars": 1..5, "comment": "optional, ≤ 500 characters" }` → `{ "success": true, "order": <Order> }`. Only the owner may rate a **DELIVERED** order, once; early/duplicate ratings return **409**.

---------------------------------------------------------------------
## 12. Canteen / Admin APIs  (roles: canteen, admin — all others 403)

### GET /api/canteen/dashboard?date=YYYY-MM-DD   (`date` optional, IST day, default today)
```json
{ "success": true, "stats": {
    "date": "2026-03-10", "timezone": "Asia/Kolkata",
    "totalOrders": 13, "pendingOrders": 3, "activeOrders": 4, "completedOrders": 4,
    "rejectedOrders": 1, "cancelledOrders": 1,
    "todaysOrders": 10, "todaysCompletedOrders": 3, "todaysRevenue": 475.5,
    "statusBreakdown": { "PLACED": 3, "ACCEPTED": 1, "DELIVERED": 4 } } }
```
Definitions: `totalOrders` all-time · `pendingOrders` = PLACED · `activeOrders` = ACCEPTED+PREPARING+READY+ASSIGNED+PICKED_UP · `completedOrders` = DELIVERED (all-time) · `todaysOrders` = orders **created** during the IST day · `todaysRevenue` = sum of `totalAmount` of orders **DELIVERED during the IST day** (₹). Rejected/cancelled/undelivered orders are never revenue. With `?date=`, the `today*` fields describe that day; the others stay all-time.

### GET /api/canteen/orders  — paginated
Query: `view=incoming|pending|active|completed|closed|all` (default `all`; `incoming`/`pending` = PLACED oldest-first; `active`; `completed` = DELIVERED newest-delivered first; `closed` = REJECTED+CANCELLED) · `status=<exact status>` (overrides `view`) · `date=YYYY-MM-DD` (created that IST day) · `search=<part of order number>` · `page` · `limit`.
→ `{ "success": true, "orders": [<Order>], "pagination": {...} }`

### Status actions — all `POST`, body optional `{ "reason": "..." }`, all return `{ "success": true, "order": <Order> }`
| Endpoint | Moves | Notes |
|---|---|---|
| `/api/canteen/orders/:id/accept` | PLACED → ACCEPTED | notifies customer |
| `/api/canteen/orders/:id/reject` | PLACED → REJECTED | **`reason` required** (400 without) |
| `/api/canteen/orders/:id/preparing` | ACCEPTED → PREPARING | |
| `/api/canteen/orders/:id/ready` | PREPARING → READY | |
| `/api/orders/:orderId/assign` | READY → ASSIGNED | agreed contract, see below |

Wrong state → **409** `Cannot change order status from ACCEPTED to ACCEPTED`. Two staff pressing the same button at once → one 200, one 409.

### GET /api/canteen/delivery-staff
`{ "success": true, "deliveryStaff": [ { "id": "...", "name": "Ravi Kumar", "email": "ravi@...", "role": "delivery", "college": "...", "isActive": true, "createdAt": "..." } ] }` — active delivery users of your college.

### POST /api/orders/:orderId/assign   (canteen | admin) — AGREED CONTRACT
Request: `{ "deliveryPersonId": "665f..." }` → `{ "success": true, "order": <Order> }` with `status: "ASSIGNED"`, `assignedDelivery`, `assignedAt`, `assignedBy`.
Rules: only when the order is **READY**; the delivery person must be an **active delivery-role user of your college**; no duplicate assignment (even under concurrency).
Errors: 400 bad/missing id · 401 · 403 role not canteen/admin · 404 order not found (or other college) or person not found / wrong role / other college / inactive · **409** order not READY · **409** already assigned.
Notifies the delivery person and the customer (`DELIVERY_ASSIGNED`).
`POST /api/canteen/orders/:id/assign` is kept as an alias (it also still accepts the old field name `deliveryUserId`). New code must use the endpoint above.

Food/menu management for canteen staff uses the §10 endpoints.

---------------------------------------------------------------------
## 13. Delivery APIs  (role: delivery only — all others 403)
Every query is pinned to *the logged-in delivery person's own assignments*; anyone else's order is **404**.

### GET /api/delivery/dashboard
`{ "success": true, "stats": { "date": "2026-03-10", "assignedOrders": 1, "pickedUpOrders": 0, "activeOrders": 1, "deliveredToday": 4, "totalDelivered": 37 } }` — only the logged-in delivery person's own numbers.

### GET /api/delivery/orders — paginated
My current assignments (status ASSIGNED or PICKED_UP), oldest assignment first → `{ success, orders: [<Order>], pagination }`

### GET /api/delivery/orders/:id
Assignment details → `{ "success": true, "order": <Order> }` (customer name, `location`, `items`, `notes`, `assignedAt`, `assignedBy`).

### POST /api/delivery/orders/:id/pickup   body optional `{ "reason" }`
ASSIGNED → PICKED_UP. 409 if the order is not ASSIGNED. 404 if it is not assigned to you. Notifies customer.
### POST /api/delivery/orders/:id/deliver   body `{ "pickupCode": "4821" }`
PICKED_UP → DELIVERED only when the 4-digit code matches the order. A missing or wrong code returns 400; five wrong attempts lock verification with 429. The code is never returned in delivery API responses. 409 if not picked up. Notifies customer. Both return `{ success, order }`.

### GET /api/delivery/history — paginated
Orders I delivered, newest first → `{ success, orders, pagination }`

---------------------------------------------------------------------
## 14. Notification APIs  (any logged-in user — each user sees only their own)

### GET /api/notifications?unread=true&page=&limit=
```json
{ "success": true,
  "notifications": [ { "_id": "...", "id": "...", "college": "...", "recipient": "665f...", "type": "ORDER_ACCEPTED",
     "title": "Order accepted", "message": "Your order ORD-000042 has been accepted by the canteen.",
     "order": "6650...", "isRead": false, "readAt": null, "createdAt": "2026-03-10T06:31:10.000Z" } ],
  "unreadCount": 3,
  "pagination": { "page": 1, "limit": 20, "total": 7, "totalPages": 1 } }
```
### GET /api/notifications/unread-count → `{ "success": true, "unreadCount": 3 }`
### PATCH /api/notifications/:id/read → `{ success, notification }` (idempotent; 404 if not yours)
### POST /api/notifications/read-all → `{ "success": true, "updated": 3 }`
Polling is the delivery mechanism (e.g. every 10–15 s on the order screen); there is no websocket.

---------------------------------------------------------------------
## 15. Which team member uses which APIs

> Team split: Aadesh = backend/auth, Parth = teacher/staff app, Faisal = admin/canteen panel, Anshul = delivery module.

| Module | Suggested owner | APIs |
|---|---|---|
| **Student / teacher ordering app** | Parth | `/api/auth/*` (login, refresh, logout, `GET/PATCH /me`, `change-password`), `/api/meta/constants`, `/api/categories` (GET), `/api/foods` (GET), `/api/orders` (POST, `/my`, `/:id`, `/:id/history`, `/:id/cancel`), `/api/notifications/*` |
| **Canteen / admin app** | Faisal | `/api/auth/*`, `/api/categories`, `/api/foods` (full CRUD + availability), `/api/canteen/*` (dashboard, orders queue, accept/reject/preparing/ready, delivery-staff, `reports/sales`, `reports/foods`), `POST /api/orders/:orderId/assign`, `/api/orders/:id`, `/api/orders/:id/history`, `/api/orders/:id/cancel`, `/api/notifications/*`, `POST /api/auth/staff` (admin creates canteen/delivery accounts) |
| **Delivery app** | Anshul | `/api/auth/*`, `/api/delivery/*` (dashboard, orders, orders/:id, pickup, deliver, history), `/api/notifications/*` |
| **Backend + auth (owner)** | you | everything above + `/api/platform/*`, `/api/users`, `/api/notices` |

Shared rules for all three: (1) one `Order` shape (§9) — don't invent fields;
(2) status strings come from `/api/meta/constants`; (3) never send prices,
totals or `collegeId`; (4) treat 404 on an order as "not available to you";
(5) serialise token refreshes; (6) show `details[].message` to users on 400s.

### The whole flow in one picture
1. Admin (`POST /api/auth/staff`) creates canteen + delivery accounts.
2. Canteen creates categories + foods (`/api/categories`, `/api/foods`).
3. Student `GET /api/foods` → `POST /api/orders` → polls `GET /api/orders/:id` & `/api/notifications`.
4. Canteen `GET /api/canteen/orders?view=incoming` → `accept` → `preparing` → `ready` → `POST /api/orders/:orderId/assign` (pick a person from `/api/canteen/delivery-staff`).
5. Delivery `GET /api/delivery/dashboard`, `GET /api/delivery/orders` → `pickup` → `deliver`.
6. Canteen watches `GET /api/canteen/dashboard`.

## 15b. v3.1 additions (this release)

### Location (shared structure, used in `POST /api/orders` and every Order response)
```json
{ "building": "Main Block", "floor": "2", "room": "Lab 204", "instructions": "Knock twice" }
```
All fields are optional strings, but **`room` or `name` is required**. `name` defaults to `room`; `kind` (`"lab"`|`"room"`) defaults to `"room"`; `notes` and `instructions` hold the same text. The old `{ kind, name, notes }` shape still works.

### PATCH /api/auth/me   (any logged-in user)
`{ "name": "New Name" }` → `{ success, user }`. Only `name` is editable; email/role/college are never changed here.

### POST /api/auth/change-password   (any logged-in user, rate limited)
`{ "currentPassword": "...", "newPassword": "..." }` → `{ success, message, accessToken, refreshToken }`.
New password: 8–128 chars, at least one letter and one digit, different from the current one. 401 if the current password is wrong. All old refresh tokens are revoked; store the returned new pair. (This letter+digit rule applies to change-password only; registration still requires 8+ characters.)

### GET /api/canteen/reports/sales?period=daily|monthly&from=YYYY-MM-DD&to=YYYY-MM-DD   (canteen | admin)
Counts only DELIVERED orders of your college, grouped by delivery time in IST. `from`/`to` optional (`to` is inclusive).
```json
{ "success": true, "report": { "period": "daily", "timezone": "Asia/Kolkata",
  "rows": [ { "period": "2026-03-10", "orders": 12, "itemsSold": 30, "totalSales": 2450.5 } ],
  "summary": { "orders": 12, "totalSales": 2450.5 } } }
```
### GET /api/canteen/reports/foods?from=&to=&limit=10   (canteen | admin)
Best sellers among DELIVERED orders → `{ "success": true, "foods": [ { "foodId": "...", "name": "Sandwich", "quantitySold": 30, "revenue": 1500 } ] }`

### GET /api/canteen/reports/ratings  (canteen | admin)
Average customer rating by item → `{ "success": true, "ratings": [ { "foodId": "...", "name": "Sandwich", "averageRating": 4.5, "ratingCount": 12 } ] }`.

## 16. Rules for adding any further module

1. Model your collection the way `src/models/Notice.js` is modeled: a
   required, immutable `college` ref, a tenant-aware index, and
   `withTenantScope(schema)`.
2. Write controllers the way `src/controllers/noticeController.js` is
   written: every read/write goes through `Model.scoped*(req.tenant.collegeId, ...)`
   — never `Model.find()` / `Model.findById()` directly on a tenant-owned
   model.
3. Protect routes with `authenticate` first, then `authorize(...roles)` for
   the roles allowed to perform that action. Add new roles to
   `src/config/roles.js` only if truly needed; the existing five
   (`student/teacher/admin/canteen/delivery`) are meant to already cover
   these modules.
4. Never read `collegeId` from `req.body`/`req.query`/`req.params` for
   authorization. If a route legitimately needs to reference a *different*
   college's id for some reason, that almost certainly belongs behind
   `requirePlatformAdmin`, not a normal tenant-scoped role.

## Food photo upload (added)
`POST /api/foods/image` — roles `canteen`, `admin`. Body `{ "data": "<base64 JPEG|PNG|WebP, max 2 MB decoded>", "contentType": "image/jpeg" }`.
`201 { success: true, image: "/uploads/foods/<collegeId>/<random>.jpg" }`. Send that string as `image` in `POST/PUT /api/foods`.
Type is detected from file bytes (SVG/other rejected, 400). Files are served publicly (random 128-bit names) from `GET /uploads/...`;
clients resolve the relative path against the server origin. Storage dir = `UPLOAD_DIR` (use a persistent volume in production). Rate limit 60 uploads / 15 min / IP.

## Self-service colleges and college administration

- `POST /api/public/colleges/register` (public, rate limited): body
  `{ collegeName, city, adminName, email, password, firebaseIdToken, confirmDuplicateName? }`.
  Verifies a fresh Firebase email/password token server-side and creates a self-trial college plus its admin. Unverified email returns `202 verificationRequired`; the admin must verify before receiving a session.
  Duplicate-name confirmation is returned with machine code `COLLEGE_NAME_EXISTS`.
- `GET /api/college/me` (admin): returns college details, canteen open state/timings, and trial counters.
- `GET /api/college/canteen-status` (any authenticated tenant role): returns `{ isOpen, openingTime, closingTime }`.
- `POST /api/college/regenerate-code` (admin, 5/hour): replaces the college code immediately.
- `PATCH /api/college/settings` (admin): accepts any of `{ requireStudentApproval, canteenIsOpen, canteenOpeningTime, canteenClosingTime }`; times must be 24-hour `HH:mm`.
- `GET /api/users?approvalStatus=pending` (admin), `POST /api/users/:id/approve`,
  `POST /api/users/:id/reject`.
- `GET /api/platform/overview`, `GET /api/platform/colleges`, and
  `PATCH /api/platform/colleges/:id/status` require `platformRole=platform_admin`.

Trial colleges activate on the first successful order. Trial student limits and expiry return
machine codes `TRIAL_LIMIT_REACHED` and `TRIAL_EXPIRED`. Pending/rejected accounts are blocked
from login, Firebase login, refresh, and protected endpoints.
