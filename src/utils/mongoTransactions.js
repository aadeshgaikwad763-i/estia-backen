const mongoose = require('mongoose');
const ApiError = require('./ApiError');

function supportsTransactions() {
  const topologyType = mongoose.connection.client?.topology?.description?.type;
  return topologyType === 'ReplicaSetWithPrimary' || topologyType === 'Sharded';
}

async function withTransaction(work) {
  if (!supportsTransactions()) {
    throw ApiError.unavailable('This operation requires MongoDB transaction support');
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = { supportsTransactions, withTransaction };
