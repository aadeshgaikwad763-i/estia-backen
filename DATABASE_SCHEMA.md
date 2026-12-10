# ESTIA — Database Schema & Relationships

One MongoDB database. Every tenant-owned collection has a required, immutable
`college` reference and is only accessed through `scoped*` helpers.
`ts` = `createdAt`/`updatedAt` added by Mongoose. Money fields are **integer paise**.

## Relationship diagram
```
College 1 ───< User ───< RefreshToken
   │              │
   │              ├──────────────────────────────┐ customer
   ├───< FoodCategory 1 ───< Food                │
   │                          ^ (snapshot only)  v
   ├───< Order >──────────────┘ items[].food ... Order ───< OrderStatusHistory
   │       │  assignedDelivery / assignedBy / cancelledBy -> User
   ├───< Notification  (recipient -> User, order -> Order)
   ├───< Notice
   └───< Counter  (per-college order-number sequence)
```
`Order.items[].food` stores the Food `_id` for reference only; the name and
unit price are copied into the item, so deleting/editing a Food never alters an
existing order.

## Collections

### College
`name`, `code` (unique, upper-case), `address`, `isActive`, `canteenIsOpen` (default true), `canteenOpeningTime`/`canteenClosingTime` (`HH:mm`), ts.

### User  *(tenant-owned)*
`name`, `email` (unique), `passwordHash` (never selected), `role` ∈ student|teacher|admin|canteen|delivery,
`platformRole` (null | platform_admin), `college`→College, `emailVerified`, `isActive`, `pushTokens` (hidden FCM tokens), ts.
Public registrations require a verified email before login or authenticated API access. Staff created through `/auth/staff` retain the default verified state.

### RefreshToken
`user`→User, `college`→College, `tokenHash` (unique), `family`, `expiresAt` (TTL), `revokedAt`, `replacedByTokenHash`, `createdByIp`, ts.

### Notice  *(tenant-owned)* — `title`, `body`, `createdBy`→User, `college`, ts.

### FoodCategory  *(tenant-owned)*
| field | type | notes |
|---|---|---|
| college | ObjectId→College | immutable |
| name | String ≤60 | |
| nameKey | String | lower-case name, drives uniqueness; hidden from API |
| sortOrder | Number | default 0 |
Unique: `(college, nameKey)`.

### Food  *(tenant-owned)*
| field | type | notes |
|---|---|---|
| college | ObjectId→College | immutable |
| name / nameKey | String ≤100 | unique per college, case-insensitive |
| description | String ≤500 | |
| pricePaise | Integer 1…1,000,000 | API shows `price` in ₹ |
| image | String ≤500 | http(s) URL or `/path` |
| category | ObjectId→FoodCategory | required |
| isAvailable | Boolean | default true |
| isLowStock | Boolean | manual staff-facing flag; no stock count or automatic decrement |
| prepTimeMinutes | Number | 1–240; default 10 |
| createdBy / updatedBy | ObjectId→User | |

### Order  *(tenant-owned)* — the shared model
| field | type | notes |
|---|---|---|
| college | ObjectId→College | immutable |
| orderNumber | String | `ORD-000042`, unique per college, from `Counter` |
| customer | ObjectId→User | immutable; the student/teacher who ordered |
| items[] | `{ food, name, unitPricePaise, quantity, lineTotalPaise }` | price snapshot; ≥1 item |
| itemCount | Number | sum of quantities |
| totalAmountPaise | Number | server-computed |
| paymentMethod | enum | `COUNTER` (default) or `UPI`; records the user's choice |
| pickupCode | String | four-digit code; hidden from non-customer reads |
| estimatedReadyAt | Date | estimated from the longest line-item prep time |
| rating | `{ stars, comment, ratedAt, ratedBy }` | optional; customer can rate once after delivery |
| location | `{ building, floor, room, kind: lab\|room, name, notes, instructions }` | delivery destination (`room` or `name` required; `notes` = `instructions`) |
| notes | String ≤300 | customer note |
| status | enum | see API_CONTRACT §8; default `PLACED` |
| statusUpdatedAt | Date | |
| assignedDelivery / assignedAt / assignedBy | User / Date / User | `null` until assigned |
| acceptedAt, rejectedAt, preparingAt, readyAt, pickedUpAt, deliveredAt, cancelledAt | Date | when each status was reached |
| rejectionReason, cancellationReason | String ≤300 | |
| cancelledBy | ObjectId→User | |

### OrderStatusHistory  *(tenant-owned, append-only)*
`order`→Order, `fromStatus` (null for creation), `toStatus`, `changedBy`→User, `changedByRole`, `reason`, `createdAt`.
(API names: `previousStatus`, `newStatus`, `updatedBy`, `updatedByRole`, `timestamp`.)

### Notification  *(tenant-owned)*
`recipient`→User, `type` (see API_CONTRACT §8), `title`, `message`, `order`→Order, `isRead`, `readAt`, `createdAt`.

### Counter  *(tenant-owned)*
`college`, `key` (`'order'`), `seq` — atomically incremented to mint order numbers.

## Indexes
See API_CONTRACT §7 (kept next to the contract so both stay in sync).

## Integrity & concurrency guarantees
| Rule | How it is enforced |
|---|---|
| No cross-college reads/writes | `college` in every filter via `tenantScope`; aggregates start with a tenant `$match` |
| One status change wins | `findOneAndUpdate({_id, status: <expected>})` compare-and-set; loser gets 409 |
| No duplicate delivery assignment | `findOneAndUpdate({_id, assignedDelivery: null, status: 'READY'})` → sets `status: 'ASSIGNED'` |
| No duplicate order numbers | atomic `$inc` on `Counter`, unique `(college, orderNumber)` |
| No status change without history | history row written right after the update; if that write fails the status is rolled back and the request fails |
| Refresh-token single use | atomic claim `revokedAt: null → now` |
| Exact money | integer paise, integer arithmetic only |

### Self-service college fields
`College`: `city`, `ownerPhone` (E.164, sparse unique), `ownerEmail`,
`requireStudentApproval` (default false), `activated` (default true), `trialEndsAt`,
`studentLimit`, `codeRotatedAt`, `registeredVia` (`platform|self`), `lastOrderAt`,
and `suspendedReason`. Existing/platform-created colleges remain `activated=true`.

`User.approvalStatus` is `approved|pending|rejected` and defaults to `approved` for
backward compatibility. Approval changes are recorded in `AdminAuditLog`.
