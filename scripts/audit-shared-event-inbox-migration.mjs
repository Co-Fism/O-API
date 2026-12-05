import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) throw new Error('MONGO_URI must be configured for the read-only Shared Inbox migration assessment.');
const databaseName = new URL(uri).pathname.replace(/^\\//, '');
if (!/(^|_)test($|_)/i.test(databaseName) && process.env.ALLOW_PRODUCTION_READ_ONLY_AUDIT !== 'true') {
  throw new Error('Refusing to inspect a non-test database without ALLOW_PRODUCTION_READ_ONLY_AUDIT=true.');
}

try {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 5 });
  const database = mongoose.connection.db;
  const hello = await database.admin().command({ hello: 1 });
  if (!hello.setName && !hello.msg?.includes('isdbgrid')) {
    throw new Error('Shared Inbox assessment requires a MongoDB replica set or sharded cluster.');
  }
  const collectionNames = new Set((await database.listCollections({}, { nameOnly: true }).toArray()).map(item => item.name));
  const legacy = database.collection('domain_event_inbox');
  const shared = database.collection('shared_domain_event_inbox');
  const legacyConsumers = collectionNames.has('domain_event_inbox') ? await legacy.distinct('consumerName') : [];
  const sharedConsumers = collectionNames.has('shared_domain_event_inbox') ? await shared.distinct('consumerName') : [];
  const consumers = [...new Set([...legacyConsumers, ...sharedConsumers])].sort();
  const assessments = [];
  for (const consumerName of consumers) {
    const legacyCount = collectionNames.has('domain_event_inbox') ? await legacy.countDocuments({ consumerName }) : 0;
    const sharedCount = collectionNames.has('shared_domain_event_inbox') ? await shared.countDocuments({ consumerName }) : 0;
    let overlapCount = 0;
    if (legacyCount > 0 && collectionNames.has('shared_domain_event_inbox')) {
      const overlap = await legacy.aggregate([
        { $match: { consumerName } },
        { $lookup: {
          from: 'shared_domain_event_inbox',
          let: { legacyEventId: '$eventId' },
          pipeline: [
            { $match: { $expr: { $and: [ { $eq: ['$consumerName', consumerName] }, { $eq: ['$eventId', '$$legacyEventId'] } ] } } },
            { $project: { _id: 1 } },
            { $limit: 1 },
          ],
          as: 'sharedMatches',
        } },
        { $match: { 'sharedMatches.0': { $exists: true } } },
        { $count: 'count' },
      ], { maxTimeMS: 15000 }).toArray();
      overlapCount = overlap[0]?.count ?? 0;
    }
    const status = overlapCount > 0 ? 'OVERLAP_REQUIRES_REVIEW'
      : legacyCount > 0 ? 'LEGACY_RECEIPTS_REMAIN'
      : sharedCount > 0 ? 'SHARED_ONLY'
      : 'EMPTY';
    assessments.push({ consumerName, legacyCount, sharedCount, overlapCount, status, operatorQuiescenceRequired: true });
  }
  const indexReady = collectionNames.has('shared_domain_event_inbox')
    ? (await shared.listIndexes().toArray()).some(index => index.name === 'uniq_shared_inbox_consumer_event' && index.unique === true && index.key?.consumerName === 1 && index.key?.eventId === 1)
    : false;
  console.log(JSON.stringify({ readOnly: true, sharedInboxUniqueIndexReady: indexReady, consumerCount: assessments.length, consumers: assessments }, null, 2));
} catch (error) {
  console.error('Shared Inbox migration assessment failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
