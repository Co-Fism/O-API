import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
const apply = process.env.PCC_USERS_MIGRATION_APPLY === '1';
const backupVerified = process.env.PCC_USERS_BACKUP_VERIFIED === '1';
const collectionName = 'pcc_user_events';
const legacyType = 'LEGACY_PROVISIONING';
const aggregateVersionIndex = 'uq_pcc_user_event_aggregate_version_v2';
const timelineIndex = 'ix_pcc_user_event_timeline_v2';

function indexMatches(index, key, unique) {
  return JSON.stringify(Object.entries(index?.key ?? {})) === JSON.stringify(Object.entries(key))
    && Boolean(index?.unique) === Boolean(unique);
}

async function assertReplicaSetOrSharded(database) {
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('PCCUsers transactional persistence requires a MongoDB replica set or sharded cluster.');
  }
}

async function preflight(collection) {
  const malformed = await collection.find({
    $or: [{ aggregateId: { $exists: false } }, { aggregateVersion: { $exists: false } }],
  }).limit(1).toArray();
  if (malformed.length) throw new Error('Preflight blocked: event records without aggregateId or aggregateVersion must be reconciled first.');

  const duplicate = await collection.aggregate([
    { $project: { aggregateType: { $ifNull: ['$aggregateType', legacyType] }, aggregateId: 1, aggregateVersion: 1 } },
    { $group: { _id: { aggregateType: '$aggregateType', aggregateId: '$aggregateId', aggregateVersion: '$aggregateVersion' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $limit: 1 },
  ]).next();
  if (duplicate) throw new Error(`Preflight blocked: duplicate aggregate event identity ${JSON.stringify(duplicate._id)}.`);

  const indexes = await collection.listIndexes().toArray();
  const named = indexes.find(index => index.name === aggregateVersionIndex);
  if (named && !indexMatches(named, { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 }, true)) {
    throw new Error(`Preflight blocked: index name ${aggregateVersionIndex} exists with an unexpected definition.`);
  }
  return { indexes, count: await collection.countDocuments({}) };
}

async function verifyPostflight(collection, expectedCount) {
  const missingType = await collection.countDocuments({ $or: [{ aggregateType: { $exists: false } }, { aggregateType: null }] });
  if (missingType !== 0) throw new Error(`Postflight failed: ${missingType} events have no aggregateType.`);
  const count = await collection.countDocuments({});
  if (count !== expectedCount) throw new Error(`Postflight failed: event count changed from ${expectedCount} to ${count}.`);
  const indexes = await collection.listIndexes().toArray();
  const aggregateIndex = indexes.find(index => index.name === aggregateVersionIndex);
  const timeline = indexes.find(index => index.name === timelineIndex);
  if (!indexMatches(aggregateIndex, { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 }, true)) throw new Error('Postflight failed: namespaced unique aggregate-version index is missing or incorrect.');
  if (!indexMatches(timeline, { aggregateType: 1, aggregateId: 1, occurredAt: 1 }, false)) throw new Error('Postflight failed: event timeline index is missing or incorrect.');
  if (indexes.some(index => index.name === 'uq_pcc_user_event_aggregate_version')) throw new Error('Postflight failed: legacy un-namespaced unique index remains.');
}

if (!uri) throw new Error('MONGO_URI must be configured before running the PCCUsers outbox migration.');
if (apply && !backupVerified) throw new Error('Apply blocked: verify a restorable backup first, then set PCC_USERS_BACKUP_VERIFIED=1.');

try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15_000 });
  const database = mongoose.connection.db;
  await assertReplicaSetOrSharded(database);
  const found = await database.listCollections({ name: collectionName }, { nameOnly: true }).toArray();
  if (found.length === 0 && !apply) {
    console.log(`[DRY_RUN] Would create collection ${collectionName}.`);
    console.log('[DRY_RUN] No database changes were made.');
  } else {
    if (found.length === 0) { await database.createCollection(collectionName); console.log(`[CREATED] ${collectionName}`); }
    const collection = database.collection(collectionName);
    const { indexes, count } = await preflight(collection);
    const legacyFilter = { $or: [{ aggregateType: { $exists: false } }, { aggregateType: null }] };
    const legacyCount = await collection.countDocuments(legacyFilter);
    console.log(`[PREFLIGHT_OK] events=${count}, legacyEventsToNamespace=${legacyCount}`);
    if (!apply) {
      console.log(`[DRY_RUN] Would namespace legacy events, create ${aggregateVersionIndex} and ${timelineIndex}, then remove the legacy index.`);
      console.log('[DRY_RUN] No database changes were made.');
    } else {
      if (legacyCount > 0) await collection.updateMany(legacyFilter, { $set: { aggregateType: legacyType } });
      if (!indexes.some(index => index.name === aggregateVersionIndex)) {
        await collection.createIndex({ aggregateType: 1, aggregateId: 1, aggregateVersion: 1 }, { unique: true, name: aggregateVersionIndex });
      }
      const aggregateIndex = (await collection.listIndexes().toArray()).find(index => index.name === aggregateVersionIndex);
      if (!indexMatches(aggregateIndex, { aggregateType: 1, aggregateId: 1, aggregateVersion: 1 }, true)) throw new Error('Migration stopped: new unique index failed verification; legacy index was not removed.');
      const currentTimeline = (await collection.listIndexes().toArray()).find(index => index.name === timelineIndex);
      if (!currentTimeline) await collection.createIndex({ aggregateType: 1, aggregateId: 1, occurredAt: 1 }, { name: timelineIndex });
      if (indexes.some(index => index.name === 'uq_pcc_user_event_aggregate_version')) await collection.dropIndex('uq_pcc_user_event_aggregate_version');
      await verifyPostflight(collection, count);
      console.log('[MIGRATION_SUCCESS] PCCUsers event stream migration and postflight verification passed.');
    }
  }
} catch (error) {
  console.error('[PCC_USERS_MIGRATION_FAILED]', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
