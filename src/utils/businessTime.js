/**
 * Business-day arithmetic in Asia/Kolkata (IST, UTC+05:30, no daylight saving).
 *
 * "Today" for the canteen means 00:00:00.000 -> 23:59:59.999 IST - NOT the
 * server's local day and NOT the UTC day. (An order placed at 00:15 IST is
 * 18:45 UTC of the previous calendar day, which is exactly the case a naive
 * `new Date().setHours(0,0,0,0)` on a UTC server gets wrong.)
 *
 * Because India observes no DST the offset is constant, so a fixed offset is
 * exact and needs no timezone database.
 */
const { BUSINESS_TZ_OFFSET_MINUTES, BUSINESS_TIMEZONE } = require('../config/constants');

const OFFSET_MS = BUSINESS_TZ_OFFSET_MINUTES * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad(n) {
  return String(n).padStart(2, '0');
}

function rangeFromYMD(y, m0, d) {
  const startMs = Date.UTC(y, m0, d) - OFFSET_MS;
  return {
    timezone: BUSINESS_TIMEZONE,
    date: `${y}-${pad(m0 + 1)}-${pad(d)}`,
    start: new Date(startMs), // inclusive
    end: new Date(startMs + DAY_MS), // exclusive
  };
}

/** The IST business day containing `now`. */
function getBusinessDayRange(now = new Date()) {
  const ist = new Date(now.getTime() + OFFSET_MS);
  return rangeFromYMD(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
}

/**
 * The IST business day for a 'YYYY-MM-DD' string, or null if the string is
 * not a real calendar date (e.g. '2026-02-30').
 */
function parseBusinessDate(dateString) {
  if (typeof dateString !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) return null;
  const y = Number(match[1]);
  const m0 = Number(match[2]) - 1;
  const d = Number(match[3]);
  const check = new Date(Date.UTC(y, m0, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m0 || check.getUTCDate() !== d) {
    return null;
  }
  return rangeFromYMD(y, m0, d);
}

module.exports = { getBusinessDayRange, parseBusinessDate };
