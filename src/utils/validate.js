/**
 * Small dependency-free request validator.
 *
 * Usage:
 *   const v = new Validator();
 *   const name  = v.string(body, 'name', { required: true, max: 80 });
 *   const qty   = v.int(body, 'quantity', { required: true, min: 1, max: 20 });
 *   v.done();                       // throws ApiError 400 listing EVERY problem
 *
 * Every getter returns the cleaned value (or undefined if absent & optional)
 * and records problems instead of throwing, so a client sees all of its
 * mistakes in one response: { details: [{ field, message }, ...] }.
 */
const ApiError = require('./ApiError');

const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// req.body is whatever the client sent. Anything that is not a JSON object
// (array, string, null) is treated as an empty body.
function bodyOf(req) {
  return isPlainObject(req.body) ? req.body : {};
}

function isObjectIdString(value) {
  return typeof value === 'string' && OBJECT_ID_RE.test(value);
}

class Validator {
  constructor() {
    this.errors = [];
  }

  add(field, message) {
    this.errors.push({ field, message });
  }

  has(src, field) {
    return src[field] !== undefined && src[field] !== null && src[field] !== '';
  }

  _missing(src, field, required) {
    if (this.has(src, field)) return false;
    if (required) this.add(field, `${field} is required`);
    return true;
  }

  string(src, field, { required = false, min = 1, max = 500, pattern, patternMessage } = {}) {
    if (this._missing(src, field, required)) return undefined;
    const raw = src[field];
    if (typeof raw !== 'string') {
      this.add(field, `${field} must be a string`);
      return undefined;
    }
    const value = raw.trim();
    if (value.length < min) {
      this.add(field, `${field} must be at least ${min} character${min === 1 ? '' : 's'}`);
      return undefined;
    }
    if (value.length > max) {
      this.add(field, `${field} must be at most ${max} characters`);
      return undefined;
    }
    if (pattern && !pattern.test(value)) {
      this.add(field, patternMessage || `${field} has an invalid format`);
      return undefined;
    }
    return value;
  }

  // Like string() but never trims - used for passwords.
  secret(src, field, { required = false, min = 8, max = 128 } = {}) {
    if (this._missing(src, field, required)) return undefined;
    const raw = src[field];
    if (typeof raw !== 'string') {
      this.add(field, `${field} must be a string`);
      return undefined;
    }
    if (raw.length < min) {
      this.add(field, `${field} must be at least ${min} characters`);
      return undefined;
    }
    if (raw.length > max) {
      this.add(field, `${field} must be at most ${max} characters`);
      return undefined;
    }
    return raw;
  }

  email(src, field, { required = false } = {}) {
    const value = this.string(src, field, { required, max: 254 });
    if (value === undefined) return undefined;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      this.add(field, `${field} must be a valid email address`);
      return undefined;
    }
    return value.toLowerCase();
  }

  int(src, field, { required = false, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
    if (this._missing(src, field, required)) return undefined;
    let raw = src[field];
    // Query strings arrive as strings; JSON bodies as numbers. Accept both,
    // but only plain base-10 integers.
    if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) raw = Number(raw.trim());
    if (typeof raw !== 'number' || !Number.isInteger(raw)) {
      this.add(field, `${field} must be an integer`);
      return undefined;
    }
    if (raw < min || raw > max) {
      this.add(field, `${field} must be between ${min} and ${max}`);
      return undefined;
    }
    return raw;
  }

  boolean(src, field, { required = false } = {}) {
    if (this._missing(src, field, required)) return undefined;
    const raw = src[field];
    if (typeof raw === 'boolean') return raw;
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    this.add(field, `${field} must be a boolean`);
    return undefined;
  }

  oneOf(src, field, allowed, { required = false } = {}) {
    if (this._missing(src, field, required)) return undefined;
    const raw = src[field];
    if (typeof raw !== 'string' || !allowed.includes(raw)) {
      this.add(field, `${field} must be one of: ${allowed.join(', ')}`);
      return undefined;
    }
    return raw;
  }

  objectId(src, field, { required = false } = {}) {
    if (this._missing(src, field, required)) return undefined;
    const raw = src[field];
    if (!isObjectIdString(raw)) {
      this.add(field, `${field} must be a valid id`);
      return undefined;
    }
    return raw;
  }

  // http(s) URL or a site-relative path like /uploads/pizza.jpg
  imageRef(src, field, { required = false, max = 500 } = {}) {
    const value = this.string(src, field, { required, max });
    if (value === undefined) return undefined;
    if (!/^(https?:\/\/[^\s]+|\/[^\s]*)$/i.test(value)) {
      this.add(field, `${field} must be an http(s) URL or a path starting with /`);
      return undefined;
    }
    return value;
  }

  done() {
    if (this.errors.length > 0) {
      throw ApiError.badRequest('Validation failed', this.errors);
    }
  }
}

/** Validates a :param route id. Throws 400 (not 500) on malformed ids. */
function requireObjectIdParam(value, name = 'id') {
  if (!isObjectIdString(value)) {
    throw ApiError.badRequest(`Invalid ${name}`);
  }
  return value;
}

module.exports = { Validator, bodyOf, isPlainObject, isObjectIdString, requireObjectIdParam };
