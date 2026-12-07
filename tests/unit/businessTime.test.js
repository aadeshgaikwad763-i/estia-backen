const { getBusinessDayRange, parseBusinessDate } = require('../../src/utils/businessTime');

describe('IST business day', () => {
  test('midday IST -> that calendar day, 00:00 IST to next 00:00 IST', () => {
    const r = getBusinessDayRange(new Date('2026-03-10T06:30:00.000Z')); // 12:00 IST
    expect(r.date).toBe('2026-03-10');
    expect(r.start.toISOString()).toBe('2026-03-09T18:30:00.000Z');
    expect(r.end.toISOString()).toBe('2026-03-10T18:30:00.000Z');
    expect(r.timezone).toBe('Asia/Kolkata');
  });

  test('18:45 UTC is already the NEXT day in India (00:15 IST)', () => {
    const r = getBusinessDayRange(new Date('2026-03-10T18:45:00.000Z'));
    expect(r.date).toBe('2026-03-11');
  });

  test('18:29 UTC is still the same IST day (23:59 IST)', () => {
    const r = getBusinessDayRange(new Date('2026-03-10T18:29:59.999Z'));
    expect(r.date).toBe('2026-03-10');
  });

  test('exact start boundary is inclusive, end is exclusive', () => {
    const r = getBusinessDayRange(new Date('2026-03-10T18:30:00.000Z')); // 00:00 IST on the 11th
    expect(r.date).toBe('2026-03-11');
    expect(r.start.toISOString()).toBe('2026-03-10T18:30:00.000Z');
  });

  test('year/month boundaries', () => {
    expect(getBusinessDayRange(new Date('2026-12-31T20:00:00.000Z')).date).toBe('2027-01-01');
    expect(getBusinessDayRange(new Date('2028-02-28T19:00:00.000Z')).date).toBe('2028-02-29'); // leap year
  });

  test('day length is always exactly 24h', () => {
    const r = getBusinessDayRange(new Date('2026-07-01T00:00:00.000Z'));
    expect(r.end.getTime() - r.start.getTime()).toBe(24 * 60 * 60 * 1000);
  });
});

describe('parseBusinessDate', () => {
  test('valid date', () => {
    const r = parseBusinessDate('2026-03-10');
    expect(r.date).toBe('2026-03-10');
    expect(r.start.toISOString()).toBe('2026-03-09T18:30:00.000Z');
  });
  test('rejects impossible or malformed dates', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '10-03-2026', '2026-3-1', '', 'today', null, undefined, 20260310]) {
      expect(parseBusinessDate(bad)).toBeNull();
    }
  });
});
