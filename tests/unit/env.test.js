const { spawnSync } = require('node:child_process');
const path = require('node:path');

const envModule = path.resolve(__dirname, '../../src/config/env.js');

function loadEnvInChild({ mongoUri, jwtSecret }) {
  return spawnSync(process.execPath, ['-e', `require(${JSON.stringify(envModule)})`], {
    cwd: __dirname,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'production',
      MONGO_URI: mongoUri,
      JWT_ACCESS_SECRET: jwtSecret,
    },
  });
}

describe('production environment configuration', () => {
  test('requires an explicit MongoDB URI', () => {
    const result = loadEnvInChild({ mongoUri: '', jwtSecret: 'x'.repeat(64) });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('MONGO_URI');
  });

  test('requires a long explicit JWT access secret', () => {
    const result = loadEnvInChild({ mongoUri: 'mongodb://localhost/estia', jwtSecret: 'x'.repeat(63) });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('JWT_ACCESS_SECRET');
  });

  test('starts with explicit production database and JWT settings', () => {
    const result = loadEnvInChild({ mongoUri: 'mongodb://localhost/estia', jwtSecret: 'x'.repeat(64) });
    expect(result.status).toBe(0);
  });
});
