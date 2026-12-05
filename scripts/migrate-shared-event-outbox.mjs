import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured before running the shared outbox migration.');

const indexes = [
  [{ eventId: 1 }, { unique: true, name: 'uniq_shared_outbox_event_id' }],
  [{ status: 1, availableAt: 1, occurredAt: 1 }, {
    name: 'shared_outbox_claim_due_idx',
    partialFilterExpression: { status: { $in: ['PENDING', 'PROCESSING'] } },
  }],
  [{ status: 1, leaseUntil: 1 }, {
    name: 'shared_outbox_lease_expiry_idx',
    partialFilterExpression: { status: 'PROCESSING' },
  }],
  [{ 'retention.mode': 1, 'retention.expiresAt': 1, status: 1 }, {
    name: 'shared_outbox_retention_due_idx',
    partialFilterExpression: { status: 'PUBLISHED', 'retention.mode': 'TTL', 'retention.legalHold': false },
  }],
  [{ tenantId: 1, eventId: 1 }, { name: 'shared_outbox_tenant_event_idx', sparse: true }],
];

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('Shared outbox requires a MongoDB replica set or sharded cluster with transaction support.');
  }

  const collectionName = 'shared_domain_event_outbox';
  const exists = await database.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  if (exists.length === 0) await database.createCollection(collectionName);
  const collection = database.collection(collectionName);

  const existingIndexes = await collection.listIndexes().toArray();
  for (const [keys, options] of indexes) {
    const existing = existingIndexes.find(index => index.name === options.name);
    if (existing) {
      const sameKeys = JSON.stringify(existing.key) === JSON.stringify(keys);
      const sameUnique = Boolean(existing.unique) === Boolean(options.unique);
      const samePartial = JSON.stringify(existing.partialFilterExpression ?? {}) === JSON.stringify(options.partialFilterExpression ?? {});
      if (!sameKeys || !sameUnique || !samePartial) {
        throw new Error('Existing shared outbox index has an incompatible definition: ' + options.name + '. Resolve it manually; migration will not drop indexes.');
      }
    }
    await collection.createIndex(keys, options);
  }

const attemptsCollectionName = 'shared_domain_event_delivery_attempts';
  const attemptsExists = await database.listCollections({ name: attemptsCollectionName }, { nameOnly: true }).toArray();
  if (attemptsExists.length === 0) await database.createCollection(attemptsCollectionName);
  const attemptsCollection = database.collection(attemptsCollectionName);
  const attemptIndexes = [
    [{ attemptId: 1 }, { unique: true, name: 'uniq_shared_delivery_attempt_id' }],
    [{ eventId: 1, attemptNumber: 1 }, { unique: true, name: 'uniq_shared_delivery_event_attempt_number' }],
  ];
  const existingAttemptIndexes = await attemptsCollection.listIndexes().toArray();
  for (const [keys, options] of attemptIndexes) {
    const existing = existingAttemptIndexes.find(index => index.name === options.name);
    if (existing) {
      const sameKeys = JSON.stringify(existing.key) === JSON.stringify(keys);
      const sameUnique = Boolean(existing.unique) === Boolean(options.unique);
      if (!sameKeys || !sameUnique) {
        throw new Error('Existing delivery-attempt index has an incompatible definition: ' + options.name + '. Resolve it manually; migration will not drop indexes.');
      }
    }
    await attemptsCollection.createIndex(keys, options);
  }

  console.log('Shared domain-event outbox and delivery-attempt collections and indexes are ready. No event data was modified.');
} catch (error) {
  console.error('Shared domain-event outbox migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
