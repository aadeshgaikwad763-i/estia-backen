const { generateCollegeCode, initials } = require('../../src/utils/collegeCode');

describe('collegeCode', () => {
  test('formats initials and an unambiguous 4-character suffix', () => {
    const code = generateCollegeCode('Government Polytechnic Kalyan Pune');
    expect(code).toMatch(/^[A-Z0-9_-]+$/);
    expect(code.length).toBeLessThanOrEqual(20);
    expect(code).toMatch(/-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
  });

  test('uses a short initial prefix and EST fallback', () => {
    expect(initials('Government Polytechnic Kalyan Pune')).toBe('GPKP');
    expect(initials('---')).toBe('EST');
  });
});
