/**
 * One-time, idempotent migration enforcing one SellerApplication per applicant.
 *
 * Run against the target database before deploying the application version
 * that relies on the unique index:
 *   MONGO_URI="..." pnpm run migrate:seller-application-unique-applicant
 *
 * This migration never deletes or merges application records. It aborts and
 * reports duplicate applicant IDs so an operator can resolve them deliberately.
 */
import mongoose from 'mongoose';

const uri = process.env.MONGO_URI;
if (!uri) {
  throw new Error('MONGO_URI must be configured before running this migration.');
}

const collectionName = 'seller_applications';
const indexName = 'uniq_seller_application_per_applicant';

try {
  await mongoose.connect(uri);
  const database = mongoose.connection.db;
  const existingCollection = await database
    .listCollections({ name: collectionName }, { nameOnly: true })
    .toArray();
  if (existingCollection.length === 0) {
    await database.createCollection(collectionName);
  }
  const collection = database.collection(collectionName);

  const duplicates = await collection
    .aggregate([
      {
        $group: {
          _id: '$applicantUserId',
          count: { $sum: 1 },
          applicationIds: { $push: '$_id' },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: 25 },
    ])
    .toArray();

  if (duplicates.length > 0) {
    throw new Error(
      'Cannot enforce one application per applicant. Resolve these duplicate groups manually; no records were changed: ' +
        JSON.stringify(duplicates),
    );
  }

  const indexes = await collection.listIndexes().toArray();
  const existing = indexes.find((index) => index.name === indexName);

  if (existing && existing.unique !== true) {
    await collection.dropIndex(indexName);
  }

  const singleFieldIndexes = indexes.filter(
    (index) =>
      index.name !== '_id_' &&
      index.key?.applicantUserId === 1 &&
      Object.keys(index.key).length === 1 &&
      index.name !== indexName,
  );

  for (const index of singleFieldIndexes) {
    await collection.dropIndex(index.name);
  }

  await collection.createIndex(
    { applicantUserId: 1 },
    { unique: true, name: indexName },
  );

  console.log('Verified unique SellerApplication applicant index.');
} catch (error) {
  console.error('SellerApplication uniqueness migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
