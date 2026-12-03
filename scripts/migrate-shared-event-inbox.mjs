import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured before the shared inbox migration.');

const definitions = [
  {
    collectionName: 'shared_domain_event_inbox',
    indexes: [
      [{ consumerName: 1, eventId: 1 }, { unique: true, name: 'uniq_shared_inbox_consumer_event' }],
      [{ expiresAt: 1 }, {
        name: 'shared_inbox_retention_due_idx',
        partialFilterExpression: { retentionMode: 'TTL', status: 'PROCESSED' },
      }],
    ],
  },
  {
    collectionName: 'shared_domain_event_inbox_admission',
    indexes: [
      [{ consumerName: 1, scopeKey: 1, windowStart: 1 }, {
        unique: true,
        name: 'uniq_shared_inbox_admission_window',
      }],
      [{ expiresAt: 1 }, {
        expireAfterSeconds: 0,
        name: 'shared_inbox_admission_ttl_idx',
      }],
    ],
  },
  {
    collectionName: 'shared_domain_event_inbox_capacity',
    indexes: [
      [{ consumerName: 1, scopeKey: 1 }, {
        unique: true,
        name: 'uniq_shared_inbox_capacity_scope',
      }],
    ],
  },
];

function sameDefinition(existing, keys, options) {
  const sameKeys = JSON.stringify(existing.key) === JSON.stringify(keys);
  const sameUnique = Boolean(existing.unique) === Boolean(options.unique);
  const sameTtl = (existing.expireAfterSeconds ?? null) === (options.expireAfterSeconds ?? null);
  const samePartial = JSON.stringify(existing.partialFilterExpression ?? {}) ===
    JSON.stringify(options.partialFilterExpression ?? {});
  return sameKeys && sameUnique && sameTtl && samePartial;
}

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('Shared Inbox requires a MongoDB replica set or sharded cluster with transaction support.');
  }

  for (const definition of definitions) {
    const exists = await database.listCollections({ name: definition.collectionName }, { nameOnly: true }).toArray();
    if (exists.length === 0) await database.createCollection(definition.collectionName);
    const collection = database.collection(definition.collectionName);
    const existingIndexes = await collection.listIndexes().toArray();

    for (const [keys, options] of definition.indexes) {
      const existing = existingIndexes.find(index => index.name === options.name);
      if (existing && !sameDefinition(existing, keys, options)) {
        throw new Error(
          'Existing Shared Inbox index has an incompatible definition: ' + options.name +
          '. Resolve it manually; migration will not drop or replace indexes.',
        );
      }
      await collection.createIndex(keys, options);
    }
  }

  const legacyExists = await database.listCollections({ name: 'domain_event_inbox' }, { nameOnly: true }).toArray();
  const legacyReceiptCount = legacyExists.length
    ? await database.collection('domain_event_inbox').countDocuments({})
    : 0;

  console.log('Shared Inbox collections and indexes are ready. No receipt data was copied, deleted or rewritten.');
  console.log('Legacy domain_event_inbox receipts requiring explicit reconciliation: ' + legacyReceiptCount);
  if (legacyReceiptCount > 0) {
    console.log('Legacy consumers must remain on the compatibility Inbox until their receipts are reconciled.');
  }
} catch (error) {
  console.error('Shared Inbox migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
