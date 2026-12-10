const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const { verifyAccessToken } = require('../utils/tokens');
const User = require('../models/User');

/**
 * authenticate
 *
 * 1. Verifies the access token's signature + expiry.
 * 2. Loads the user FROM THE DATABASE by the id in the token.
 * 3. Builds req.tenant from that fresh DB record - NOT from the JWT payload
 *    and NEVER from req.body/req.query/req.params.
 *
 * This is what makes "change the collegeId and read someone else's
 * college's data" impossible: nothing downstream ever looks at a
 * client-supplied collegeId for authorization purposes. The tenant context
 * for the entire request is fixed, once, here.
 *
 * It also means a role change, a deactivation, or (in principle) a tenant
 * reassignment made by an admin takes effect on the user's very next
 * request rather than only after their access token expires.
 */
const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    throw ApiError.unauthorized('Missing or malformed Authorization header');
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch (err) {
    throw ApiError.unauthorized('Invalid or expired access token');
  }

  const user = await User.findById(decoded.sub).populate('college');

  if (!user || !user.isActive) {
    throw ApiError.unauthorized('Account not found or deactivated');
  }
  if (!user.college || !user.college.isActive) {
    throw ApiError.unauthorized('College not found or deactivated');
  }
  if (user.emailVerified === false) {
    const error = ApiError.forbidden('Please verify your email before using ESTIA');
    error.code = 'EMAIL_NOT_VERIFIED';
    throw error;
  }
  if ((user.approvalStatus || 'approved') === 'pending') {
    throw ApiError.forbidden('Waiting for approval by your college admin');
  }
  if (user.approvalStatus === 'rejected') {
    throw ApiError.forbidden('Your account was rejected by your college admin');
  }

  req.user = user;
  req.tenant = {
    collegeId: user.college._id.toString(),
    collegeCode: user.college.code,
    isPlatformAdmin: user.platformRole === 'platform_admin',
  };

  next();
});

module.exports = authenticate;
