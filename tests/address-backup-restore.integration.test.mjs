import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import mongoose from 'mongoose';

const sourceUri = process.env.ADDRESS_TEST_MONGO_URI
  ?? 'mongodb://127.0.0.1:27017/address_stage_b_test?replicaSet=rs0';
const toolsContainer = process.env.ADDRESS_MONGO_TOOLS_CONTAINER ?? 'o-api-ci-mongodb';
const sourceUrl = new URL(sourceUri);
const sourceDatabase = sourceUrl.pathname.replace(/^\\/+|\\/+$/g, '');
const restoreDatabase = `${sourceDatabase}_restore_${randomUUID().replaceAll('-', '')}`;
const archivePath = `/tmp/address-phase8-${randomUUID()}.archive`;

function dockerExec(...args) {
  return execFileSync('docker', ['exec', toolsContainer, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('MongoDB backup and isolated restore preserve Address receipt data and unique index', { timeout: 60000 }, async () => {
  assert.match(sourceDatabase, /_test$/, 'backup drill must only target an isolated test database');
  assert.ok(toolsContainer.length > 0);

  const sourceConnection = await mongoose.createConnection(sourceUri).asPromise();
  const restoreUrl = new URL(sourceUri);
  restoreUrl.pathname = `/${restoreDatabase}`;
  const restoreConnection = await mongoose.createConnection(restoreUrl.toString()).asPromise();
  const sourceCollection = sourceConnection.db.collection('address_aggregates');
  const restoreCollection = restoreConnection.db.collection('address_aggregates');

  const now = new Date();
  const fixture = {
    _id: new mongoose.Types.ObjectId(),
    aggregateId: new mongoose.Types.ObjectId(),
    ownerUserId: new mongoose.Types.ObjectId().toHexString(),
    creationRequestId: randomUUID(),
    creationRequestFingerprint: 'a'.repeat(64),
    label: 'Address Backup Restore Drill',
    location: {
      countryCode: 'DE',
      province: { name: 'Hamburg' },
      city: { name: 'Hamburg' },
    },
    details: { addressLine: 'Backup Restore Test Street 1' },
    postalCode: '20095',
    buyer: { fullName: 'Backup Restore Test', phone: '+4915112345678' },
    recipient: { fullName: 'Backup Restore Test', phone: '+4915112345678' },
    isDefault: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  try {
    await sourceCollection.createIndex(
      { ownerUserId: 1, creationRequestId: 1 },
      {
        unique: true,
        name: 'uniq_address_create_request_per_owner',
        partialFilterExpression: { creationRequestId: { $type: 'string' } },
      },
    );
    await sourceCollection.insertOne(fixture);

    dockerExec(
      'mongodump',
      `--uri=${sourceUri}`,
      '--collection=address_aggregates',
      `--archive=${archivePath}`,
      '--gzip',
    );
    dockerExec(
      'mongorestore',
      '--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0',
      `--archive=${archivePath}`,
      '--gzip',
      `--nsFrom=${sourceDatabase}.address_aggregates`,
      `--nsTo=${restoreDatabase}.address_aggregates`,
    );

    const restored = await restoreCollection.findOne({ _id: fixture._id });
    assert.deepEqual(restored, fixture);
    assert.equal(
      await restoreCollection.countDocuments({
        ownerUserId: fixture.ownerUserId,
        creationRequestId: fixture.creationRequestId,
      }),
      1,
    );
    const indexes = await restoreCollection.listIndexes().toArray();
    const receiptIndex = indexes.find(index => index.name === 'uniq_address_create_request_per_owner');
    assert.ok(receiptIndex, 'restore must recreate the durable idempotency index');
    assert.equal(receiptIndex.unique, true);
    assert.deepEqual(receiptIndex.partialFilterExpression, {
      creationRequestId: { $type: 'string' },
    });
  } finally {
    await restoreConnection.dropDatabase().catch(() => undefined);
    await sourceCollection.deleteOne({ _id: fixture._id }).catch(() => undefined);
    await Promise.all([
      sourceConnection.close().catch(() => undefined),
      restoreConnection.close().catch(() => undefined),
    ]);
    try {
      dockerExec('rm', '-f', archivePath);
    } catch {
      // Preserve the primary assertion/backup failure; the container is ephemeral in CI.
    }
  }
});
