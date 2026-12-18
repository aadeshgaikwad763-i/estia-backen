const app = require('./app');
const env = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
const { startAutoAssignLoop } = require('./services/orderService');

async function start() {
  await connectDB();
  const server = app.listen(env.port, () => {
    // eslint-disable-next-line no-console
    console.log(`ESTIA backend listening on port ${env.port} [${env.nodeEnv}]`);
  });

  // Retry assignment of READY orders that had no delivery person available.
  const autoAssignTimer = env.autoAssignDelivery ? startAutoAssignLoop() : null;

  // Graceful shutdown: stop taking requests, let in-flight ones finish, close DB.
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    if (autoAssignTimer) clearInterval(autoAssignTimer);
    // eslint-disable-next-line no-console
    console.log(`${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    server.close(async () => {
      try {
        await disconnectDB();
      } finally {
        process.exit(0);
      }
    });
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  // eslint-disable-next-line no-console
  console.error('Unhandled promise rejection:', reason);
});

start().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start server:', err);
  process.exit(1);
});
