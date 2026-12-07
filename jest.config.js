module.exports = {
  testEnvironment: 'node',
  testTimeout: 30000,
  verbose: true,
  setupFiles: ['<rootDir>/tests/envSetup.js'],
  testPathIgnorePatterns: ['/node_modules/'],
};
