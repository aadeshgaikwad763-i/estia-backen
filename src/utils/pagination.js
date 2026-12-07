const { PAGINATION } = require('../config/constants');
const { Validator } = require('./validate');

/**
 * Parses ?page=&limit= from req.query. Invalid values -> 400 (never silently
 * coerced), so a frontend bug is visible instead of hidden.
 */
function parsePagination(query = {}) {
  const v = new Validator();
  const page = v.int(query, 'page', { min: 1, max: 1000000 }) ?? 1;
  const limit = v.int(query, 'limit', { min: 1, max: PAGINATION.MAX_LIMIT }) ?? PAGINATION.DEFAULT_LIMIT;
  v.done();
  return { page, limit, skip: (page - 1) * limit };
}

function paginationMeta(total, page, limit) {
  return { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = { parsePagination, paginationMeta, escapeRegex };
