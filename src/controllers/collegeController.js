const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const College = require('../models/College');
const User = require('../models/User');
const { Validator, bodyOf } = require('../utils/validate');
const { generateCollegeCode } = require('../utils/collegeCode');
const { trialStatus } = require('../services/collegeTrial');

const getMyCollege = asyncHandler(async (req, res) => {
  const college = await College.findById(req.tenant.collegeId);
  const studentCount = await User.countDocuments({ college: college._id, role: 'student' });
  res.json({
    success: true,
    name: college.name,
    code: college.code,
    city: college.city || '',
    requireStudentApproval: college.requireStudentApproval === true,
    canteenIsOpen: college.canteenIsOpen !== false,
    canteenOpeningTime: college.canteenOpeningTime,
    canteenClosingTime: college.canteenClosingTime,
    trial: trialStatus(college, studentCount),
  });
});

const getCanteenStatus = asyncHandler(async (req, res) => {
  const college = await College.findById(req.tenant.collegeId).select(
    'canteenIsOpen canteenOpeningTime canteenClosingTime'
  );
  if (!college) throw ApiError.notFound('College not found');
  res.json({
    success: true,
    isOpen: college.canteenIsOpen !== false,
    openingTime: college.canteenOpeningTime,
    closingTime: college.canteenClosingTime,
  });
});

const regenerateCode = asyncHandler(async (req, res) => {
  const college = await College.findById(req.tenant.collegeId);
  let newCode;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = generateCollegeCode(college.name);
    if (!(await College.findOne({ code: candidate, _id: { $ne: college._id } }))) {
      newCode = candidate;
      break;
    }
  }
  if (!newCode) throw ApiError.unavailable('Could not generate a unique college code');
  college.code = newCode;
  college.codeRotatedAt = new Date();
  await college.save();
  res.json({ success: true, code: newCode });
});

const updateSettings = asyncHandler(async (req, res) => {
  const body = bodyOf(req);
  const v = new Validator();
  const requireStudentApproval = v.boolean(body, 'requireStudentApproval');
  const canteenIsOpen = v.boolean(body, 'canteenIsOpen');
  const openingTime = v.string(body, 'canteenOpeningTime', { max: 5 });
  const closingTime = v.string(body, 'canteenClosingTime', { max: 5 });
  if (openingTime !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(openingTime)) {
    v.add('canteenOpeningTime', 'canteenOpeningTime must be a valid HH:mm time');
  }
  if (closingTime !== undefined && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(closingTime)) {
    v.add('canteenClosingTime', 'canteenClosingTime must be a valid HH:mm time');
  }
  if (
    requireStudentApproval === undefined &&
    canteenIsOpen === undefined &&
    openingTime === undefined &&
    closingTime === undefined
  ) {
    v.add('settings', 'At least one setting must be supplied');
  }
  v.done();
  const update = {};
  if (requireStudentApproval !== undefined) update.requireStudentApproval = requireStudentApproval;
  if (canteenIsOpen !== undefined) update.canteenIsOpen = canteenIsOpen;
  if (openingTime !== undefined) update.canteenOpeningTime = openingTime;
  if (closingTime !== undefined) update.canteenClosingTime = closingTime;
  const college = await College.findByIdAndUpdate(
    req.tenant.collegeId,
    { $set: update },
    { new: true, runValidators: true }
  );
  if (!college) throw ApiError.notFound('College not found');
  res.json({
    success: true,
    requireStudentApproval: college.requireStudentApproval,
    canteenIsOpen: college.canteenIsOpen,
    canteenOpeningTime: college.canteenOpeningTime,
    canteenClosingTime: college.canteenClosingTime,
  });
});

module.exports = { getMyCollege, getCanteenStatus, regenerateCode, updateSettings };
