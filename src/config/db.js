const mongoose = require('mongoose');
const env = require('./env');

async function connectDB(uri = env.mongoUri) {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, {
    // Fail fast with a clear error instead of hanging for 30s when MongoDB is down.
    serverSelectionTimeoutMS: 10000,
    maxPoolSize: 20,
  });

  if (env.nodeEnv !== 'test') {
    mongoose.connection.on('disconnected', () => console.warn('[db] MongoDB disconnected')); // eslint-disable-line no-console
    mongoose.connection.on('reconnected', () => console.log('[db] MongoDB reconnected')); // eslint-disable-line no-console
    mongoose.connection.on('error', (err) => console.error('[db] MongoDB error:', err.message)); // eslint-disable-line no-console
  }
  return mongoose.connection;
}

async function disconnectDB() {
  await mongoose.disconnect();
}

// 1 = connected
function isDbReady() {
  return mongoose.connection.readyState === 1;
}

module.exports = { connectDB, disconnectDB, isDbReady };
