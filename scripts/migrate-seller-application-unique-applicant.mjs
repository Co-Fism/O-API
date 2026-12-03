/**
 * Idempotent migration enforcing one active SellerApplication per applicant.
 * Cancelled applicant history is retained with isCurrent=false and does not block reapplication.
 *
 * Run against the target database before deploying the application version
 * that relies on the unique index:
 *   MONGO_URI="..." pnpm run migrate:seller-application-unique-applicant
 *
 * This migration never deletes or merges application records. Existing records are
 * marked current; duplicate applicant groups abort before index changes.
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
      { $match: { isCurrent: { $ne: false } } },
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

  // Preserve all existing records as current. This is safe because duplicate
  // active applicants were checked above and no record is deleted or merged.
  await collection.updateMany(
    { isCurrent: { $ne: false } },
    { $set: { isCurrent: true } },
  );

  // Backfill operational timestamps for records created before the queue/SLA
  // fields existed. updatedAt is the safest available approximation; for
  // statusChangedAt prefer the last recorded decision/submission timestamp.
  await collection.updateMany(
    { $or: [{ lastActivityAt: { $exists: false } }, { statusChangedAt: { $exists: false } }] },
    [{
      $set: {
        lastActivityAt: {
          $max: [
            { $ifNull: ['$lastActivityAt', { $ifNull: ['$updatedAt', '$createdAt'] }] },
            { $ifNull: ['$decidedAt', '$createdAt'] },
            { $ifNull: ['$reviewCompletedAt', '$createdAt'] },
            { $ifNull: ['$reviewAssignedAt', '$createdAt'] },
            { $ifNull: ['$submittedAt', '$createdAt'] },
          ],
        },
        statusChangedAt: { $ifNull: ['$statusChangedAt', { $ifNull: ['$updatedAt', '$createdAt'] }] },
      },
    }],
  );

  // Resume the legacy privileged re-application outbox flow under the unified
  // retention finalizer; it must wait for encrypted-document cleanup as well.
  await collection.updateMany(
    { notificationOutbox: { $elemMatch: { type: 'REAPPLY_ALLOWED' } } },
    { $set: { retentionCleanupQueued: true } },
  );

  // Completed applications are contract records and must never be affected by
  // a legacy expiry outbox item. Cancel stale expiry notices on those records.
  await collection.updateMany(
    { status: 'COMPLETED' },
    { $set: { retentionCleanupQueued: false }, $pull: { notificationOutbox: { type: 'EXPIRED' } } },
  );
  // Legacy expiry jobs did not always change the lifecycle status. Lock those
  // applications as EXPIRED so activation cannot race with their finalization.
  await collection.updateMany(
    { status: { $ne: 'COMPLETED' }, retentionCleanupQueued: true, notificationOutbox: { $elemMatch: { type: 'EXPIRED' } } },
    { $set: { status: 'EXPIRED' } },
  );

  const indexes = await collection.listIndexes().toArray();
  const existing = indexes.find((index) => index.name === indexName);
  if (existing) {
    const hasCorrectPartialFilter =
      existing.unique === true &&
      JSON.stringify(existing.partialFilterExpression ?? {}) === JSON.stringify({ isCurrent: true });
    if (!hasCorrectPartialFilter) {
      await collection.dropIndex(indexName);
    }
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
    {
      unique: true,
      name: indexName,
      partialFilterExpression: { isCurrent: true },
    },
  );

  // Explicit operational indexes are created here because production may
  // disable Mongoose autoIndex. createIndex is idempotent for matching specs.
  await collection.createIndex(
    { status: 1, statusChangedAt: 1, reviewOwnerId: 1 },
    { name: 'seller_application_review_queue_idx' },
  );
  await collection.createIndex(
    { reviewOwnerId: 1, reviewAssignedAt: -1 },
    { name: 'seller_application_reviewer_assignment_idx' },
  );
  await collection.createIndex(
    { 'audit.at': 1, 'audit.actorId': 1 },
    { name: 'seller_application_audit_actor_time_idx' },
  );
  await collection.createIndex(
    { status: 1, lastActivityAt: 1 },
    { name: 'seller_application_retention_sla_idx' },
  );
  await collection.createIndex(
    { 'notificationOutbox.status': 1, 'notificationOutbox.lockedAt': 1 },
    { name: 'seller_application_notification_lock_idx' },
  );
  await collection.createIndex(
    { 'documentCleanupOutbox.status': 1, 'documentCleanupOutbox.lockedAt': 1 },
    { name: 'seller_application_cleanup_lock_idx' },
  );

  console.log('Verified active-applicant uniqueness and seller application operations indexes.');
} catch (error) {
  console.error('SellerApplication uniqueness migration failed:', error);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
