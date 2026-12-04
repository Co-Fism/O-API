import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured before the shared audit migration.');

const definitions = [
  {
    collectionName: 'shared_audit_records',
    indexes: [
      [{ auditId: 1 }, { unique: true, name: 'uniq_shared_audit_id' }],
      [{ streamId: 1, sequence: 1 }, { unique: true, name: 'uniq_shared_audit_stream_sequence' }],
      [{ 'record.operationId': 1, 'record.occurredAt': -1 }, { name: 'shared_audit_operation_history' }],
      [{ 'record.tenantId': 1, streamId: 1, sequence: -1 }, { name: 'shared_audit_tenant_stream_history' }],
    ],
  },
  {
    collectionName: 'shared_audit_stream_heads',
    indexes: [
      [{ streamId: 1 }, { unique: true, name: 'uniq_shared_audit_stream_head' }],
    ],
  },
  {
    collectionName: 'shared_audit_checkpoint_outbox',
    indexes: [
      [{ checkpointId: 1 }, { unique: true, name: 'uniq_shared_audit_checkpoint_id' }],
      [{ streamId: 1, sequence: 1 }, { unique: true, name: 'uniq_shared_audit_checkpoint_stream_sequence' }],
      [{ status: 1, availableAt: 1, createdAt: 1 }, { name: 'shared_audit_checkpoint_pending_idx' }],
      [{ status: 1, leaseUntil: 1, createdAt: 1 }, { name: 'shared_audit_checkpoint_lease_idx' }],
    ],
  },
  {
    collectionName: 'shared_audit_checkpoint_capacity',
    indexes: [],
  },
];

function sameDefinition(existing, keys, options) {
  return JSON.stringify(existing.key) === JSON.stringify(keys) &&
    Boolean(existing.unique) === Boolean(options.unique) &&
    (existing.expireAfterSeconds ?? null) === (options.expireAfterSeconds ?? null) &&
    JSON.stringify(existing.partialFilterExpression ?? {}) === JSON.stringify(options.partialFilterExpression ?? {});
}

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('Shared Audit requires a MongoDB replica set or sharded cluster with transaction support.');
  }

  for (const definition of definitions) {
    const exists = await database.listCollections({ name: definition.collectionName }, { nameOnly: true }).toArray();
    if (exists.length === 0) await database.createCollection(definition.collectionName);
    const collection = database.collection(definition.collectionName);
    const existingIndexes = await collection.listIndexes().toArray();
    for (const [keys, options] of definition.indexes) {
      const existing = existingIndexes.find(index => index.name === options.name);
      if (existing && !sameDefinition(existing, keys, options)) {
        throw new Error('Existing Shared Audit index is incompatible: ' + options.name + '. Migration will not drop or replace indexes.');
      }
      await collection.createIndex(keys, options);
    }
  }

  const [recordCount, streamCount, activeCheckpointCount] = await Promise.all([
    database.collection('shared_audit_records').countDocuments({}),
    database.collection('shared_audit_stream_heads').countDocuments({}),
    database.collection('shared_audit_checkpoint_outbox').countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } }),
  ]);
  const checkpointCapacity = database.collection('shared_audit_checkpoint_capacity');
  await checkpointCapacity.updateOne({ _id: 'global' }, {
    $setOnInsert: { activeCount: activeCheckpointCount, maximum: 100_000 },
  }, { upsert: true });
  const checkpointLedger = await checkpointCapacity.findOne({ _id: 'global' });
  if (!checkpointLedger || checkpointLedger.activeCount !== activeCheckpointCount || checkpointLedger.maximum !== 100_000) {
    throw new Error('Shared Audit checkpoint capacity ledger is inconsistent; migration will not rewrite it.');
  }
  console.log('Shared Audit collections and indexes are ready. No audit evidence was copied, deleted or rewritten.');
  console.log('Existing shared audit records: ' + recordCount + '; stream heads: ' + streamCount);
  console.log('Active external checkpoint intents: ' + activeCheckpointCount + '; maximum: 100000');
  console.log('This migration does not configure signing keys or grant application database permissions.');
} catch (error) {
  console.error('Shared Audit migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
