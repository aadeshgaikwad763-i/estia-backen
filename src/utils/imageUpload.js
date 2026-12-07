const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const env = require('../config/env');
const ApiError = require('./ApiError');

const MAX_BYTES = 2 * 1024 * 1024; // decoded image size

/** Detect the REAL image type from magic bytes. The client-declared type / filename is never trusted. */
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: 'png' };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { ext: 'webp' };
  return null;
}

/** Decode a base64 string (optionally a data: URL) into a Buffer, enforcing the size limit. */
function decodeBase64Image(data) {
  if (typeof data !== 'string' || !data) throw ApiError.badRequest('Image data is required');
  const raw = data.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
  if (raw.length > Math.ceil((MAX_BYTES * 4) / 3) + 8) throw ApiError.badRequest('Image is too large (max 2 MB)');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) throw ApiError.badRequest('Image data is not valid base64');
  const buf = Buffer.from(raw, 'base64');
  if (buf.length > MAX_BYTES) throw ApiError.badRequest('Image is too large (max 2 MB)');
  return buf;
}

const CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** Firebase Storage driver: durable, no server disk needed. Returns a permanent tokenised https URL. */
async function saveToFirebaseStorage(collegeId, name, ext, buf) {
  const { getStorageBucket } = require('../services/firebaseIdentity'); // lazy: only when configured
  const bucket = getStorageBucket();
  const objectPath = `foods/${collegeId}/${name}`;
  const token = crypto.randomUUID();
  try {
    await bucket.file(objectPath).save(buf, {
      resumable: false,
      metadata: {
        contentType: CONTENT_TYPES[ext],
        cacheControl: 'public, max-age=2592000',
        metadata: { firebaseStorageDownloadTokens: token },
      },
    });
  } catch (error) {
    if (env.nodeEnv !== 'test') console.error('[storage] upload failed:', error.code || error.name); // eslint-disable-line no-console
    throw ApiError.unavailable('Photo storage is temporarily unavailable');
  }
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
}

/**
 * Stores a validated food photo and returns the value to save in food.image:
 *  - FIREBASE_STORAGE_BUCKET set -> Firebase Storage, absolute https URL
 *  - otherwise                   -> UPLOAD_DIR/foods/<collegeId>/, site-relative /uploads/... URL
 */
async function saveFoodImage(collegeId, buf) {
  const type = detectImageType(buf);
  if (!type) throw ApiError.badRequest('Only JPEG, PNG or WebP images are allowed');
  if (!/^[a-f0-9]{24}$/i.test(String(collegeId))) throw ApiError.badRequest('Invalid college');
  const name = `${crypto.randomBytes(16).toString('hex')}.${type.ext}`;
  if (env.firebaseStorageBucket) return saveToFirebaseStorage(collegeId, name, type.ext, buf);
  const dir = path.join(env.uploadDir, 'foods', String(collegeId));
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, name), buf, { flag: 'wx' });
  return `/uploads/foods/${collegeId}/${name}`;
}

module.exports = { detectImageType, decodeBase64Image, saveFoodImage, MAX_BYTES };
