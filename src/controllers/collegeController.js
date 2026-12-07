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
    trial: trialStatus(college, studentCount),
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
  const v = new Validator();
  const requireStudentApproval = v.boolean(bodyOf(req), 'requireStudentApproval', { required: true });
  v.done();
  const college = await College.findByIdAndUpdate(
    req.tenant.collegeId,
    { $set: { requireStudentApproval } },
    { new: true, runValidators: true }
  );
  if (!college) throw ApiError.notFound('College not found');
  res.json({ success: true, requireStudentApproval: college.requireStudentApproval });
});

module.exports = { getMyCollege, regenerateCode, updateSettings };
