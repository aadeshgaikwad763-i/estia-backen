const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const User = require('../models/User');
const { Validator, bodyOf } = require('../utils/validate');

const registerToken = asyncHandler(async (req, res) => {
  const v = new Validator();
  const token = v.string(bodyOf(req), 'token', { required: true, min: 20, max: 4096 });
  v.done();
  const user = await User.scopedFindOneAndUpdate(
    req.tenant.collegeId,
    { _id: req.user._id },
    { $addToSet: { pushTokens: token } }
  );
  if (!user) throw ApiError.notFound('User not found');
  res.json({ success: true });
});

const unregisterToken = asyncHandler(async (req, res) => {
  const v = new Validator();
  const token = v.string(bodyOf(req), 'token', { required: true, min: 20, max: 4096 });
  v.done();
  const user = await User.scopedFindOneAndUpdate(
    req.tenant.collegeId,
    { _id: req.user._id },
    { $pull: { pushTokens: token } }
  );
  if (!user) throw ApiError.notFound('User not found');
  res.json({ success: true });
});

module.exports = { registerToken, unregisterToken };
