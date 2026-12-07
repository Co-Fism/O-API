import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured before running the PCCUsers outbox migration.');

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('PCCUsers transactional outbox requires a MongoDB replica set or sharded cluster.');
  }

  const collectionName = 'pcc_user_events';
  const found = await database.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  if (found.length === 0) {
    await database.createCollection(collectionName);
  }
  const collection = database.collection(collectionName);

  // Preserve old provisioning records while explicitly identifying their origin.
  await collection.updateMany(
    { aggregateType: { $exists: false } },
    { $set: { aggregateType: 'LEGACY_PROVISIONING' } },
  );

  const existing = await collection.listIndexes().toArray();
  const oldIndex = existing.find(index => index.name === 'uq_pcc_user_event_aggregate_version');
  const nextName = 'uq_pcc_user_event_aggregate_version_v2';

  // Create the namespaced uniqueness constraint before removing the old one.
  await collection.createIndex(
    { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 },
    { unique: true, name: nextName },
  );

  if (oldIndex) {
    await collection.dropIndex(oldIndex.name);
  }

  await collection.createIndex(
    { aggregateType: 1, aggregateId: 1, occurredAt: 1 },
    { name: 'ix_pcc_user_event_timeline_v2' },
  );

  console.log('PCCUsers event stream migration completed. Legacy events were retained and namespaced.');
} catch (error) {
  console.error('PCCUsers event stream migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
