const fs = require('fs');
const os = require('os');
const path = require('path');
const mockSave = jest.fn();
jest.mock('../../src/services/firebaseIdentity', () => ({
  getStorageBucket: () => ({ name: 'demo.firebasestorage.app', file: (p) => ({ save: (b, o) => mockSave(p, b, o) }) }),
}));
const express = require('express');
const request = require('supertest');
const env = require('../../src/config/env');
const { detectImageType, decodeBase64Image, saveFoodImage } = require('../../src/utils/imageUpload');
const { uploadFoodImage } = require('../../src/controllers/foodController');
const { errorHandler } = require('../../src/middleware/errorHandler');

const COLLEGE = 'a'.repeat(24);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);
const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(16)]);
const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64)]);
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

let tmp;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'estia-up-')); env.uploadDir = tmp; });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('image type detection (magic bytes)', () => {
  test('accepts jpeg/png/webp', () => {
    expect(detectImageType(jpeg).ext).toBe('jpg');
    expect(detectImageType(png).ext).toBe('png');
    expect(detectImageType(webp).ext).toBe('webp');
  });
  test('rejects executables, SVG (script risk) and junk', () => {
    expect(detectImageType(exe)).toBeNull();
    expect(detectImageType(svg)).toBeNull();
    expect(detectImageType(Buffer.from('hello world, not an image'))).toBeNull();
  });
});

describe('decodeBase64Image', () => {
  test('decodes plain and data-URL base64', () => {
    expect(decodeBase64Image(jpeg.toString('base64')).equals(jpeg)).toBe(true);
    expect(decodeBase64Image(`data:image/jpeg;base64,${jpeg.toString('base64')}`).equals(jpeg)).toBe(true);
  });
  test('rejects empty, non-base64 and oversized data', () => {
    expect(() => decodeBase64Image('')).toThrow();
    expect(() => decodeBase64Image('not base64!!')).toThrow();
    expect(() => decodeBase64Image('A'.repeat(3 * 1024 * 1024))).toThrow(/too large/);
  });
});

describe('saveFoodImage', () => {
  test('stores under the college folder with a random server-chosen name', async () => {
    const url = await saveFoodImage(COLLEGE, jpeg);
    expect(url).toMatch(new RegExp(`^/uploads/foods/${COLLEGE}/[a-f0-9]{32}\\.jpg$`));
    expect(fs.existsSync(path.join(tmp, url.replace('/uploads/', '')))).toBe(true);
  });
  test('refuses non-images and path-traversal college ids', async () => {
    await expect(saveFoodImage(COLLEGE, exe)).rejects.toMatchObject({ statusCode: 400 });
    await expect(saveFoodImage('../../etc', jpeg)).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('POST handler', () => {
  const app = express();
  app.use((req, _res, next) => { req.tenant = { collegeId: COLLEGE }; next(); });
  app.post('/up', express.json({ limit: '3mb' }), uploadFoodImage);
  app.use(errorHandler);

  test('201 + url for a valid image, 400 for a fake one', async () => {
    const ok = await request(app).post('/up').send({ data: png.toString('base64') });
    expect(ok.status).toBe(201);
    expect(ok.body.image).toMatch(/^\/uploads\/foods\//);
    const bad = await request(app).post('/up').send({ data: exe.toString('base64'), contentType: 'image/jpeg' });
    expect(bad.status).toBe(400);
  });
});

describe('Firebase Storage driver (FIREBASE_STORAGE_BUCKET set)', () => {
  beforeEach(() => { env.firebaseStorageBucket = 'demo.firebasestorage.app'; mockSave.mockReset(); mockSave.mockResolvedValue(); });
  afterEach(() => { env.firebaseStorageBucket = ''; });

  test('uploads to foods/<college>/<random>.<ext> and returns a permanent tokenised URL; nothing written to disk', async () => {
    const before = fs.readdirSync(tmp).length;
    const url = await saveFoodImage(COLLEGE, webp);
    const [objectPath, body, opts] = mockSave.mock.calls[0];
    expect(objectPath).toMatch(new RegExp(`^foods/${COLLEGE}/[a-f0-9]{32}\\.webp$`));
    expect(body.equals(webp)).toBe(true);
    expect(opts.metadata.contentType).toBe('image/webp');
    expect(url).toMatch(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/demo\.firebasestorage\.app\/o\/foods%2F.+\?alt=media&token=[0-9a-f-]{36}$/);
    expect(url).toContain(opts.metadata.metadata.firebaseStorageDownloadTokens);
    expect(fs.readdirSync(tmp).length).toBe(before);
  });
  test('still rejects non-images before touching storage', async () => {
    await expect(saveFoodImage(COLLEGE, exe)).rejects.toMatchObject({ statusCode: 400 });
    expect(mockSave).not.toHaveBeenCalled();
  });
  test('storage failure -> 503, no leak of provider details', async () => {
    mockSave.mockRejectedValue(Object.assign(new Error('secret detail'), { code: 'storage/boom' }));
    await expect(saveFoodImage(COLLEGE, png)).rejects.toMatchObject({ statusCode: 503, message: 'Photo storage is temporarily unavailable' });
  });
});
