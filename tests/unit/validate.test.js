const { Validator, isObjectIdString, bodyOf } = require('../../src/utils/validate');
const { parsePagination, paginationMeta, escapeRegex } = require('../../src/utils/pagination');

const fails = (fn) => {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
};

describe('Validator', () => {
  test('collects every problem and throws 400 once', () => {
    const v = new Validator();
    v.string({}, 'name', { required: true });
    v.int({ quantity: 0 }, 'quantity', { required: true, min: 1 });
    v.email({ email: 'nope' }, 'email', { required: true });
    const err = fails(() => v.done());
    expect(err.statusCode).toBe(400);
    expect(err.details.map((d) => d.field).sort()).toEqual(['email', 'name', 'quantity']);
  });

  test('strings must really be strings (no objects / numbers / NoSQL operators)', () => {
    const v = new Validator();
    v.string({ a: { $ne: null } }, 'a', { required: true });
    v.string({ b: 123 }, 'b', { required: true });
    expect(fails(() => v.done()).details.length).toBe(2);
  });

  test('int accepts integers and numeric strings only', () => {
    const v = new Validator();
    expect(v.int({ n: 5 }, 'n')).toBe(5);
    expect(v.int({ n: '7' }, 'n')).toBe(7);
    expect(v.int({ n: 1.5 }, 'n')).toBeUndefined();
    expect(v.int({ n: 'abc' }, 'n')).toBeUndefined();
    expect(v.errors.length).toBe(2);
  });

  test('objectId', () => {
    expect(isObjectIdString('64b7f0a2c1d4e5f6a7b8c9d0')).toBe(true);
    for (const bad of ['123', 123, null, {}, '64b7f0a2c1d4e5f6a7b8c9dZ', 'abcdefghijkl']) {
      expect(isObjectIdString(bad)).toBe(false);
    }
  });

  test('boolean, oneOf, secret, imageRef', () => {
    const v = new Validator();
    expect(v.boolean({ x: 'true' }, 'x')).toBe(true);
    expect(v.boolean({ x: false }, 'x')).toBe(false);
    expect(v.oneOf({ k: 'lab' }, 'k', ['lab', 'room'])).toBe('lab');
    expect(v.secret({ p: 'short' }, 'p', { min: 8 })).toBeUndefined();
    expect(v.imageRef({ i: 'https://x.com/a.png' }, 'i')).toBe('https://x.com/a.png');
    expect(v.imageRef({ i: '/uploads/a.png' }, 'i')).toBe('/uploads/a.png');
    expect(v.imageRef({ i: 'javascript:alert(1)' }, 'i')).toBeUndefined();
    expect(v.errors.map((e) => e.field)).toEqual(['p', 'i']);
  });

  test('bodyOf ignores non-object bodies', () => {
    expect(bodyOf({ body: [1, 2] })).toEqual({});
    expect(bodyOf({ body: 'x' })).toEqual({});
    expect(bodyOf({ body: undefined })).toEqual({});
    expect(bodyOf({ body: { a: 1 } })).toEqual({ a: 1 });
  });
});

describe('pagination', () => {
  test('defaults and bounds', () => {
    expect(parsePagination({})).toEqual({ page: 1, limit: 20, skip: 0 });
    expect(parsePagination({ page: '3', limit: '10' })).toEqual({ page: 3, limit: 10, skip: 20 });
    expect(fails(() => parsePagination({ limit: '1000' })).statusCode).toBe(400);
    expect(fails(() => parsePagination({ page: '0' })).statusCode).toBe(400);
    expect(fails(() => parsePagination({ page: 'x' })).statusCode).toBe(400);
  });
  test('meta', () => {
    expect(paginationMeta(45, 2, 20)).toEqual({ page: 2, limit: 20, total: 45, totalPages: 3 });
    expect(paginationMeta(0, 1, 20).totalPages).toBe(1);
  });
  test('escapeRegex neutralises regex metacharacters', () => {
    expect(escapeRegex('a.b*c(d)')).toBe('a\\.b\\*c\\(d\\)');
    expect(new RegExp(escapeRegex('(a+)+$')).test('aaaa!')).toBe(false);
  });
});
