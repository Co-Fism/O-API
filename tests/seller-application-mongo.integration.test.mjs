import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';

// This suite intentionally requires an explicitly named test database.
// It never connects to MONGO_URI or the application's default database.
const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const enabled = Boolean(mongoUri);

test('MongoDB enforces applicant uniqueness, version CAS and retention freshness under races', {
  skip: !enabled,
  timeout: 30000,
}, async () => {
  const parsed = new URL(mongoUri);
  const databaseName = parsed.pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');

  await mongoose.connect(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 20,
  });

  const collectionName = `seller_application_it_${randomUUID().replaceAll('-', '')}`;
  const collection = mongoose.connection.db.collection(collectionName);

  try {
    await collection.createIndex(
      { applicantUserId: 1 },
      {
        unique: true,
        name: 'uniq_current_applicant',
        partialFilterExpression: { isCurrent: true },
      },
    );

    const applicantUserId = new mongoose.Types.ObjectId().toString();
    const competingInserts = await Promise.allSettled(
      Array.from({ length: 32 }, (_, index) => collection.insertOne({
        applicantUserId,
        isCurrent: true,
        status: 'DRAFT',
        revision: index + 1,
        __v: 0,
        createdAt: new Date(),
      })),
    );

    const inserted = competingInserts.filter((result) => result.status === 'fulfilled');
    const rejected = competingInserts.filter((result) => result.status === 'rejected');
    assert.equal(inserted.length, 1, 'exactly one concurrent current application may be inserted');
    assert.equal(rejected.length, 31, 'all competing inserts must be rejected by the unique index');
    for (const result of rejected) {
      assert.equal(result.reason?.code, 11000, 'the rejection must come from MongoDB duplicate-key enforcement');
    }

    const current = await collection.findOne({ applicantUserId, isCurrent: true });
    assert.ok(current);

    await collection.updateOne(
      { _id: current._id, isCurrent: true },
      { $set: { isCurrent: false, status: 'CANCELLED_BY_APPLICANT' } },
    );
    await collection.insertOne({
      applicantUserId,
      isCurrent: true,
      status: 'DRAFT',
      revision: 1,
      __v: 0,
      createdAt: new Date(),
    });
    assert.equal(await collection.countDocuments({ applicantUserId, isCurrent: true }), 1);
    assert.equal(await collection.countDocuments({ applicantUserId, isCurrent: false }), 1);

    const versioned = await collection.findOne({ applicantUserId, isCurrent: true });
    const concurrentDecisions = await Promise.all([
      collection.updateOne(
        { _id: versioned._id, __v: 0, status: 'DRAFT' },
        { $set: { status: 'PENDING_REVIEW', decision: 'SUBMIT' }, $inc: { __v: 1 } },
      ),
      collection.updateOne(
        { _id: versioned._id, __v: 0, status: 'DRAFT' },
        { $set: { status: 'CANCELLED_BY_APPLICANT', decision: 'CANCEL' }, $inc: { __v: 1 } },
      ),
    ]);
    assert.equal(concurrentDecisions.reduce((sum, result) => sum + result.modifiedCount, 0), 1,
      'only one competing state transition may win the version compare-and-swap');
    const afterDecision = await collection.findOne({ _id: versioned._id });
    assert.equal(afterDecision.__v, 1);

    const staleActivity = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    const freshActivity = new Date();
    await collection.updateOne(
      { _id: versioned._id },
      { $set: { lastActivityAt: freshActivity } },
    );
    const staleRetentionDelete = await collection.deleteOne({
      _id: versioned._id,
      lastActivityAt: staleActivity,
      status: { $ne: 'COMPLETED' },
    });
    assert.equal(staleRetentionDelete.deletedCount, 0,
      'a retention worker using a stale activity snapshot must not delete a recently updated application');

    const completed = await collection.insertOne({
      applicantUserId: new mongoose.Types.ObjectId().toString(),
      isCurrent: true,
      status: 'COMPLETED',
      lastActivityAt: staleActivity,
    });
    const completedDelete = await collection.deleteOne({
      _id: completed.insertedId,
      lastActivityAt: staleActivity,
      status: { $ne: 'COMPLETED' },
    });
    assert.equal(completedDelete.deletedCount, 0, 'COMPLETED contract records must never be retention-deleted');
  } finally {
    await collection.drop().catch(() => undefined);
    await mongoose.disconnect();
  }
});
