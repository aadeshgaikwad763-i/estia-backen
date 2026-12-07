const ApiError = require('../utils/ApiError');

/**
 * authorize(...roles)
 *
 * Pure RBAC check: does the authenticated user's tenant-scoped `role`
 * (student/teacher/admin/canteen/delivery) appear in the allowed list?
 * Must run AFTER `authenticate`, which populates req.user/req.tenant.
 *
 * IMPORTANT: passing this check proves the caller has the given role in
 * *their own* college - it does NOT grant them access to another college's
 * data. "College A admin" and "College B admin" both pass
 * `authorize('admin')`, but every data-access call in the controller is
 * additionally scoped to req.tenant.collegeId (see utils/tenantScope.js),
 * which is always the caller's own college. RBAC and tenant isolation are
 * therefore two independent, composable checks - a request must clear
 * BOTH: "is this role allowed to do this kind of thing" (authorize) AND
 * "is this data inside the caller's own tenant" (scoped queries) - rather
 * than one all-or-nothing gate.
 */
function authorize(...allowedRoles) {
  return function authorizeMiddleware(req, res, next) {
    if (!req.user) {
      return next(ApiError.unauthorized());
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(ApiError.forbidden(`Role '${req.user.role}' is not permitted to perform this action`));
    }
    next();
  };
}

/**
 * requirePlatformAdmin
 *
 * Gate for the small set of routes that legitimately span every college
 * (e.g. creating a new College, bootstrapping its first admin). Checks the
 * SEPARATE `platformRole` dimension, which - unlike `role` - can never be
 * set through registration or any tenant-scoped admin action (see
 * config/roles.js and src/scripts/seedPlatformAdmin.js). A normal,
 * tenant-scoped 'admin' - no matter which college - fails this check.
 */
function requirePlatformAdmin(req, res, next) {
  if (!req.user) {
    return next(ApiError.unauthorized());
  }
  if (!req.tenant?.isPlatformAdmin) {
    return next(ApiError.forbidden('Platform admin privileges required'));
  }
  next();
}

module.exports = { authorize, requirePlatformAdmin };
