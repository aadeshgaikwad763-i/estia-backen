function isTrialCollege(college) {
  return college.registeredVia === 'self';
}

function trialStatus(college, studentCount = 0) {
  if (!isTrialCollege(college) || college.activated) {
    return { active: false, endsAt: college.trialEndsAt || null, studentLimit: college.studentLimit, studentCount, activated: college.activated };
  }
  return {
    active: true,
    endsAt: college.trialEndsAt || null,
    studentLimit: college.studentLimit ?? 50,
    studentCount,
    activated: false,
  };
}

function trialBlock(college, studentCount) {
  if (!isTrialCollege(college) || college.activated) return null;
  const limit = college.studentLimit ?? 50;
  if (studentCount >= limit) return { code: 'TRIAL_LIMIT_REACHED', message: 'This college has reached its trial student limit.' };
  if (college.trialEndsAt && new Date(college.trialEndsAt).getTime() < Date.now()) {
    return { code: 'TRIAL_EXPIRED', message: 'This college trial has expired. Ask the college admin to place the first order.' };
  }
  return null;
}

module.exports = { isTrialCollege, trialStatus, trialBlock };
