const { trialStatus, trialBlock, isTrialCollege } = require('../../src/services/collegeTrial');

describe('collegeTrial', () => {
  test('existing colleges are unaffected', () => {
    expect(trialBlock({ registeredVia: 'platform', activated: true }, 100)).toBeNull();
  });

  test('blocks at the student limit before expiry', () => {
    expect(trialBlock({ registeredVia: 'self', activated: false, studentLimit: 50 }, 50)).toEqual({
      code: 'TRIAL_LIMIT_REACHED',
      message: 'This college has reached its trial student limit.',
    });
  });

  test('blocks expired trials', () => {
    expect(trialBlock({ registeredVia: 'self', activated: false, studentLimit: 50, trialEndsAt: new Date(Date.now() - 1000) }, 2)?.code).toBe('TRIAL_EXPIRED');
  });

  test('returns trial status', () => {
    expect(trialStatus({ registeredVia: 'self', activated: false, studentLimit: 50, trialEndsAt: null }, 12).active).toBe(true);
  });

  test('recognizes trial colleges', () => {
    expect(isTrialCollege({ registeredVia: 'self' })).toBe(true);
  });
});
