const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function initials(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join('')
    .slice(0, 4) || 'EST';
}

function generateCollegeCode(name) {
  const prefix = initials(name);
  const suffix = Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(0, ALPHABET.length)]).join('');
  return `${prefix}-${suffix}`.slice(0, 20);
}

module.exports = { generateCollegeCode, initials };
