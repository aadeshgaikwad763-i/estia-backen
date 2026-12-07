const { rupeesToPaise, paiseToRupees } = require('../../src/utils/money');

describe('rupeesToPaise', () => {
  test('converts exact values', () => {
    expect(rupeesToPaise(49.5)).toBe(4950);
    expect(rupeesToPaise('120.25')).toBe(12025);
    expect(rupeesToPaise(20)).toBe(2000);
    expect(rupeesToPaise('0.01')).toBe(1);
  });

  test('is immune to floating point error', () => {
    expect(rupeesToPaise(0.1)).toBe(10);
    expect(rupeesToPaise(0.29)).toBe(29);
    expect(rupeesToPaise(1.1)).toBe(110);
    expect(rupeesToPaise(19.99)).toBe(1999);
  });

  test('rejects zero, negative, NaN, Infinity, junk and >2 decimals', () => {
    for (const bad of [0, -5, NaN, Infinity, 'abc', '', '1.234', 10.999, null, undefined, {}, [], true, '-3', '1e3']) {
      expect(rupeesToPaise(bad)).toBeNull();
    }
  });

  test('respects the maximum', () => {
    expect(rupeesToPaise(100, { maxPaise: 10000 })).toBe(10000);
    expect(rupeesToPaise(100.01, { maxPaise: 10000 })).toBeNull();
  });
});

describe('integer totals stay exact', () => {
  test('3 x Rs 0.10 is exactly Rs 0.30', () => {
    const total = rupeesToPaise(0.1) * 3;
    expect(total).toBe(30);
    expect(paiseToRupees(total)).toBe(0.3);
  });
  test('paiseToRupees', () => {
    expect(paiseToRupees(45975)).toBe(459.75);
    expect(paiseToRupees(0)).toBe(0);
  });
});
