// Tenant-scoped roles: every user with one of these roles belongs to exactly one College.
const TENANT_ROLES = Object.freeze({
  STUDENT: 'student',
  TEACHER: 'teacher',
  ADMIN: 'admin',
  CANTEEN: 'canteen',
  DELIVERY: 'delivery',
});

const ALL_TENANT_ROLES = Object.values(TENANT_ROLES);

// Roles a member of the public may assign to themselves via /auth/register.
// Everything else requires an authenticated admin (tenant-scoped) or a platform admin.
const PUBLIC_SELF_REGISTER_ROLES = [TENANT_ROLES.STUDENT];

// Roles a College's own tenant-scoped admin is allowed to create for THEIR OWN college.
const ADMIN_CREATABLE_ROLES = [
  TENANT_ROLES.TEACHER,
  TENANT_ROLES.ADMIN,
  TENANT_ROLES.CANTEEN,
  TENANT_ROLES.DELIVERY,
];

// Platform role is a SEPARATE dimension from tenant `role`. It is intentionally
// NOT part of the `role` enum so it can never be set through any user-facing
// registration/role-assignment path. It can only be granted by directly writing
// to the database (see src/scripts/seedPlatformAdmin.js) or by an existing
// platform admin via the platform-only routes.
const PLATFORM_ROLES = Object.freeze({
  PLATFORM_ADMIN: 'platform_admin',
});

module.exports = {
  TENANT_ROLES,
  ALL_TENANT_ROLES,
  PUBLIC_SELF_REGISTER_ROLES,
  ADMIN_CREATABLE_ROLES,
  PLATFORM_ROLES,
};
