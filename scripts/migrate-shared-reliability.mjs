import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured before the shared reliability migration.');

const definitions = [
  {
    collectionName: 'shared_reliability_signals',
    indexes: [
      [{ signalId: 1 }, { unique: true, name: 'uniq_shared_reliability_signal_id' }],
      [{ incidentKey: 1, occurredAt: 1, signalId: 1 }, { name: 'shared_reliability_incident_history_idx' }],
      [{ incidentKey: 1, occurredAtDate: 1, signalId: 1 }, { name: 'shared_reliability_incident_history_v2_idx' }],
      [{ tenantId: 1, occurredAt: -1 }, { name: 'shared_reliability_tenant_history_idx', sparse: true }],
      [{ tenantId: 1, occurredAtDate: -1 }, { name: 'shared_reliability_tenant_history_v2_idx', sparse: true }],
    ],
  },
  {
    collectionName: 'shared_reliability_read_audit',
    indexes: [
      [{ readId: 1 }, { unique: true, name: 'uniq_shared_reliability_read_id' }],
      [{ actorId: 1, occurredAt: -1, readId: 1 }, { name: 'shared_reliability_read_actor_history_idx' }],
      [{ tenantId: 1, occurredAt: -1, readId: 1 }, { name: 'shared_reliability_read_tenant_history_idx', sparse: true }],
      [{ resource: 1, occurredAt: -1 }, { name: 'shared_reliability_read_resource_history_idx' }],
    ],
  },
  {
    collectionName: 'shared_reliability_alert_capacity',
    indexes: [],
  },
  {
    collectionName: 'shared_reliability_alert_outbox',
    indexes: [
      [{ alertId: 1 }, { unique: true, name: 'uniq_shared_reliability_alert_id' }],
      [{ status: 1, availableAt: 1, createdAt: 1 }, { name: 'shared_reliability_alert_pending_idx' }],
      [{ status: 1, leaseUntil: 1, createdAt: 1 }, { name: 'shared_reliability_alert_lease_idx' }],
      [{ tenantId: 1, status: 1, createdAt: -1 }, { name: 'shared_reliability_alert_tenant_idx', sparse: true }],
    ],
  },
  {
    collectionName: 'shared_reliability_incident_actions',
    indexes: [
      [{ commandId: 1 }, { unique: true, name: 'uniq_shared_reliability_action_command' }],
      [{ incidentKey: 1, occurredAt: 1, commandId: 1 }, { name: 'shared_reliability_incident_actions_history' }],
      [{ tenantId: 1, occurredAt: -1 }, { name: 'shared_reliability_tenant_actions_history', sparse: true }],
    ],
  },
  {
    collectionName: 'shared_reliability_incidents',
    indexes: [
      [{ incidentKey: 1 }, { unique: true, name: 'uniq_shared_reliability_incident_key' }],
      [{ status: 1, severityRank: -1, lastSeenAt: -1 }, { name: 'shared_reliability_open_incidents_idx' }],
      [{ tenantId: 1, status: 1, severityRank: -1, lastSeenAt: -1 }, { name: 'shared_reliability_tenant_incidents_idx', sparse: true }],
    ],
  },
];

function sameDefinition(existing, keys, options) {
  return JSON.stringify(existing.key) === JSON.stringify(keys) &&
    Boolean(existing.unique) === Boolean(options.unique) &&
    Boolean(existing.sparse) === Boolean(options.sparse);
}

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('Shared Reliability requires a MongoDB replica set or sharded cluster with transaction support.');
  }

  for (const definition of definitions) {
    const exists = await database.listCollections({ name: definition.collectionName }, { nameOnly: true }).toArray();
    if (exists.length === 0) await database.createCollection(definition.collectionName);
    const collection = database.collection(definition.collectionName);
    const existingIndexes = await collection.listIndexes().toArray();
    for (const [keys, options] of definition.indexes) {
      const existing = existingIndexes.find(index => index.name === options.name);
      if (existing && !sameDefinition(existing, keys, options)) {
        throw new Error('Existing Shared Reliability index is incompatible: ' + options.name + '. Migration will not drop or replace indexes.');
      }
      await collection.createIndex(keys, options);
    }
  }

  const alertOutbox = database.collection('shared_reliability_alert_outbox');
  const activeAlerts = await alertOutbox.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } });
  await database.collection('shared_reliability_alert_capacity').updateOne(
    { _id: 'global' },
    { $setOnInsert: { activeCount: activeAlerts, maximum: 100000 } },
    { upsert: true },
  );

  const [signalCount, incidentCount, alertCount] = await Promise.all([
    database.collection('shared_reliability_signals').countDocuments({}),
    database.collection('shared_reliability_incidents').countDocuments({}),
    database.collection('shared_reliability_alert_outbox').countDocuments({}),
  ]);
  console.log('Shared Reliability collections and indexes are ready. No signal or incident data was copied, deleted or rewritten.');
  console.log('Existing signal occurrences: ' + signalCount + '; incident projections: ' + incidentCount + '; alert outbox records: ' + alertCount);
} catch (error) {
  console.error('Shared Reliability migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
