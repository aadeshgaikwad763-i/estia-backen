/**
 * Money handling.
 *
 * All amounts are STORED as integer paise (1 rupee = 100 paise) so totals are
 * exact - floating point rupees (0.1 + 0.2 !== 0.3) never touch the database.
 * The HTTP API speaks RUPEES (e.g. 49.5, 120) because that is what the
 * frontends display; conversion happens only at the API boundary.
 */

/**
 * Parse a client supplied rupee amount into integer paise.
 * Accepts a finite number or a numeric string with at most 2 decimal places.
 * Returns null when the value is not a valid, strictly positive amount.
 */
function rupeesToPaise(value, { maxPaise = Number.MAX_SAFE_INTEGER } = {}) {
  let rupees;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    rupees = value;
  } else if (typeof value === 'string') {
    if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return null;
    rupees = Number(value.trim());
  } else {
    return null;
  }

  const scaled = rupees * 100;
  const paise = Math.round(scaled);
  // Reject more than two decimal places (e.g. 10.999) instead of silently rounding.
  if (Math.abs(scaled - paise) > 1e-6) return null;
  if (!Number.isSafeInteger(paise) || paise <= 0 || paise > maxPaise) return null;
  return paise;
}

function paiseToRupees(paise) {
  if (paise === null || paise === undefined) return paise;
  return Math.round(paise) / 100;
}

module.exports = { rupeesToPaise, paiseToRupees };
