import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { ObjectId } from 'bson';
import {
  ADDRESS_IDENTITY_LEDGER_COLLECTION,
  ADDRESS_AGGREGATE_COLLECTION,
  LEGACY_ADDRESS_COLLECTION,
  classifyAddressSource,
  fingerprintAddressSource,
  runAddressIdentityMigration,
} from '../scripts/migrate-address-identities.mjs';

const uri = process.env.ADDRESS_MIGRATION_TEST_MONGO_URI;
if (!uri) {
  throw new Error('ADDRESS_MIGRATION_TEST_MONGO_URI is required; migration integration tests must never silently skip.');
}

let connection;
let database;

before(async () => {
  connection = await mongoose.createConnection(uri, {
    dbName: `address_identity_migration_test_${process.pid}`,
  }).asPromise();
  database = connection.db;
});

beforeEach(async () => {
  await database.dropDatabase();
});

after(async () => {
  if (connection) {
    await connection.dropDatabase();
    await connection.close();
  }
});

function createLegacyAddress(overrides = {}) {
  return {
    _id: new ObjectId('65b2f6d2a3c4d5e6f7a8b901'),
    userId: 'owner-user-1',
    title: 'Home',
    province: 'Tehran',
    city: 'Tehran',
    street: 'Example street',
    postalCode: '1234567890',
    receiverName: 'Recipient',
    receiverPhone: '+989121234567',
    isDefault: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    ...overrides,
  };
}

function createTransitionalAggregate(overrides = {}) {
  return {
    _id: new ObjectId(),
    aggregateId: '4f8d7a2c-8a12-4f3d-9b72-6c8a9f3e2d10',
    ownerUserId: 'owner-user-2',
    label: 'Home',
    location: { countryCode: 'DE', city: { id: 'hamburg', name: 'Hamburg' } },
    details: { addressLine: 'Example Street 1' },
    buyer: { fullName: 'Buyer Name', phone: '+4915112345678' },
    recipient: { fullName: 'Buyer Name', phone: '+4915112345678', isBuyer: true },
    isDefault: true,
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

async function applyReviewedPlan() {
  const preview = await runAddressIdentityMigration({ database, mode: 'dry-run' });
  assert.match(preview.planFingerprint, /^[0-9a-f]{64}$/);
  return runAddressIdentityMigration({
    database,
    connection,
    mode: 'apply',
    expectedPlanFingerprint: preview.planFingerprint,
  });
}

async function insert(name, documents) {
  const collection = database.collection(name);
  if (documents.length) await collection.insertMany(documents);
  return collection;
}

test('source classification preserves legacy ObjectIds and never guesses legacy business fields', () => {
  const legacy = createLegacyAddress();
  const classification = classifyAddressSource(LEGACY_ADDRESS_COLLECTION, legacy);
  assert.equal(classification.kind, 'LEGACY_OBJECT_ID');
  assert.equal(classification.sourceId, legacy._id.toHexString());
  assert.equal(classification.targetAddressId, legacy._id.toHexString());
  assert.match(classification.reason, /EXPLICIT_COUNTRY_AND_SENDER_MAPPING/);

  const transitional = createTransitionalAggregate();
  assert.equal(classifyAddressSource(ADDRESS_AGGREGATE_COLLECTION, transitional).kind, 'TRANSITIONAL_UUID');
  assert.equal(fingerprintAddressSource({ b: 2, a: 1 }), fingerprintAddressSource({ a: 1, b: 2 }));
  assert.notEqual(fingerprintAddressSource({ a: 1 }), fingerprintAddressSource({ a: 2 }));
});

test('dry-run is strictly read-only and reports legacy quarantine plus UUID identity work', async () => {
  const legacy = createLegacyAddress();
  const transitional = createTransitionalAggregate();
  await insert(LEGACY_ADDRESS_COLLECTION, [legacy]);
  await insert(ADDRESS_AGGREGATE_COLLECTION, [transitional]);

  const report = await runAddressIdentityMigration({ database, mode: 'dry-run' });

  assert.equal(report.sourceCounts.legacyAddresses, 1);
  assert.equal(report.sourceCounts.transitionalAggregates, 1);
  assert.equal(report.planned, 1);
  assert.match(report.planFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(report.quarantined, 1);
  assert.deepEqual(report.writes, {
    ledgerEntries: 0,
    aggregateIdentityUpdates: 0,
    legacyDocumentsChanged: 0,
    orderDocumentsChanged: 0,
  });
  assert.equal(await database.listCollections({ name: ADDRESS_IDENTITY_LEDGER_COLLECTION }).hasNext(), false);
  const aggregateIndexes = await database.collection(ADDRESS_AGGREGATE_COLLECTION).listIndexes().toArray();
  assert.equal(aggregateIndexes.some(index => index.name === 'uniq_address_aggregate_id'), false);
  assert.equal((await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id })).aggregateId, transitional.aggregateId);
  const unchangedLegacy = await database.collection(LEGACY_ADDRESS_COLLECTION).findOne({ _id: legacy._id });
  assert.equal(unchangedLegacy._id.toHexString(), legacy._id.toHexString());
  assert.equal(unchangedLegacy.title, legacy.title);
  assert.equal(unchangedLegacy.receiverName, legacy.receiverName);
  assert.equal(unchangedLegacy.receiverPhone, legacy.receiverPhone);
  assert.equal(unchangedLegacy.isDefault, legacy.isDefault);
});

test('apply rejects a stale reviewed plan before creating the ledger or mutating source records', async () => {
  const transitional = createTransitionalAggregate();
  await insert(ADDRESS_AGGREGATE_COLLECTION, [transitional]);
  const preview = await runAddressIdentityMigration({ database, mode: 'dry-run' });

  await database.collection(ADDRESS_AGGREGATE_COLLECTION).updateOne(
    { _id: transitional._id },
    { $set: { label: 'Changed after dry-run' } },
  );

  await assert.rejects(
    runAddressIdentityMigration({
      database,
      connection,
      mode: 'apply',
      expectedPlanFingerprint: preview.planFingerprint,
    }),
    /ADDRESS_IDENTITY_MIGRATION_PLAN_FINGERPRINT_MISMATCH/,
  );
  assert.equal(await database.listCollections({ name: ADDRESS_IDENTITY_LEDGER_COLLECTION }).hasNext(), false);
  const unchangedIdentity = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  assert.equal(unchangedIdentity.aggregateId, transitional.aggregateId);
  assert.equal(unchangedIdentity.label, 'Changed after dry-run');
});

test('apply records a durable UUID mapping, changes only the live aggregate identity, and preserves historical Orders', async () => {
  const transitional = createTransitionalAggregate();
  const historicalOrder = {
    _id: new ObjectId(),
    addressId: transitional.aggregateId,
    shippingAddress: { province: 'Historical province', city: 'Historical city', street: 'Frozen snapshot' },
    status: 'PAID',
  };
  await insert(ADDRESS_AGGREGATE_COLLECTION, [transitional]);
  await insert('orders', [historicalOrder]);

  const first = await applyReviewedPlan();
  assert.equal(first.verified, 1);
  assert.equal(first.writes.aggregateIdentityUpdates, 1);

  const migrated = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  assert.equal(migrated.aggregateId._bsontype, 'ObjectId');
  assert.equal(typeof migrated.aggregateId.toHexString, 'function');
  assert.notEqual(migrated.aggregateId.toHexString(), transitional.aggregateId);
  assert.equal(migrated.ownerUserId, transitional.ownerUserId);
  assert.equal(migrated.label, transitional.label);
  assert.equal(migrated.migrationIdentity.sourceId, transitional.aggregateId);
  assert.equal(migrated.migrationIdentity.sourceFingerprint, fingerprintAddressSource(transitional));

  const ledger = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
  });
  assert.equal(ledger.status, 'VERIFIED');
  assert.equal(ledger.targetAddressId, migrated.aggregateId.toHexString());
  assert.equal(ledger.ownerUserId, transitional.ownerUserId);

  const persistedOrder = await database.collection('orders').findOne({ _id: historicalOrder._id });
  assert.equal(persistedOrder.addressId, historicalOrder.addressId);
  assert.deepEqual(persistedOrder.shippingAddress, historicalOrder.shippingAddress);
  assert.equal(persistedOrder.status, historicalOrder.status);
  const ledgerUpdatedAt = ledger.updatedAt;

  const second = await applyReviewedPlan();
  const ledgerCount = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).countDocuments({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
  });
  const stillMigrated = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  assert.equal(second.verified, 1);
  assert.equal(second.writes.aggregateIdentityUpdates, 0);
  assert.equal(ledgerCount, 1);
  assert.equal(stillMigrated.aggregateId.toHexString(), ledger.targetAddressId);
  const verifiedLedgerAfterRetry = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
  });
  assert.equal(verifiedLedgerAfterRetry.updatedAt.getTime(), ledgerUpdatedAt.getTime());
  assert.equal(second.writes.ledgerEntries, 0);
});

test('legacy address rows are durably quarantined without rewriting or deleting source data', async () => {
  const legacy = createLegacyAddress();
  await insert(LEGACY_ADDRESS_COLLECTION, [legacy]);

  const report = await applyReviewedPlan();
  const unchanged = await database.collection(LEGACY_ADDRESS_COLLECTION).findOne({ _id: legacy._id });
  const ledger = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'LEGACY_OBJECT_ID',
    sourceId: legacy._id.toHexString(),
  });

  assert.equal(report.quarantined, 1);
  assert.equal(unchanged._id.toHexString(), legacy._id.toHexString());
  assert.equal(unchanged.title, legacy.title);
  assert.equal(unchanged.province, legacy.province);
  assert.equal(unchanged.city, legacy.city);
  assert.equal(unchanged.receiverName, legacy.receiverName);
  assert.equal(unchanged.receiverPhone, legacy.receiverPhone);
  assert.equal(ledger.status, 'QUARANTINED');
  assert.equal(ledger.targetAddressId, legacy._id.toHexString());
  assert.match(ledger.quarantineReason, /EXPLICIT_COUNTRY_AND_SENDER_MAPPING/);
  assert.equal(report.writes.legacyDocumentsChanged, 0);
});

test('source fingerprint drift quarantines a UUID mapping and leaves the aggregate unchanged', async () => {
  const transitional = createTransitionalAggregate();
  await insert(ADDRESS_AGGREGATE_COLLECTION, [transitional]);
  const targetAddressId = new ObjectId().toHexString();
  const now = new Date();
  await insert(ADDRESS_IDENTITY_LEDGER_COLLECTION, [{
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
    targetAddressId,
    ownerUserId: transitional.ownerUserId,
    sourceCollection: ADDRESS_AGGREGATE_COLLECTION,
    sourceFingerprint: fingerprintAddressSource(transitional),
    migrationVersion: 1,
    status: 'PLANNED',
    createdAt: now,
    updatedAt: now,
  }]);
  await database.collection(ADDRESS_AGGREGATE_COLLECTION).updateOne(
    { _id: transitional._id },
    { $set: { label: 'Changed after planning' } },
  );

  const before = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  const report = await applyReviewedPlan();
  const after = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  const ledger = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
  });

  assert.equal(report.conflicts, 1);
  assert.equal(after.aggregateId, transitional.aggregateId);
  assert.equal(after.label, before.label);
  assert.equal(ledger.status, 'QUARANTINED');
  assert.equal(ledger.quarantineReason, 'SOURCE_FINGERPRINT_DRIFT');
});

test('target identity collision is quarantined without overwriting either aggregate', async () => {
  const transitional = createTransitionalAggregate();
  const collisionId = new ObjectId();
  await insert(ADDRESS_AGGREGATE_COLLECTION, [
    transitional,
    createTransitionalAggregate({
      _id: new ObjectId(),
      aggregateId: collisionId,
      ownerUserId: 'other-owner',
    }),
  ]);
  const now = new Date();
  await insert(ADDRESS_IDENTITY_LEDGER_COLLECTION, [{
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
    targetAddressId: collisionId.toHexString(),
    ownerUserId: transitional.ownerUserId,
    sourceCollection: ADDRESS_AGGREGATE_COLLECTION,
    sourceFingerprint: fingerprintAddressSource(transitional),
    migrationVersion: 1,
    status: 'PLANNED',
    createdAt: now,
    updatedAt: now,
  }]);

  const report = await applyReviewedPlan();
  const source = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  const ledger = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: transitional.aggregateId,
  });

  assert.equal(report.conflicts, 1);
  assert.equal(source.aggregateId, transitional.aggregateId);
  assert.equal(ledger.status, 'QUARANTINED');
  assert.equal(ledger.quarantineReason, 'TARGET_ADDRESS_ID_COLLISION');
});

test('malformed aggregate identities are quarantined instead of coerced', async () => {
  const malformed = createTransitionalAggregate({ aggregateId: 'not-an-object-id-or-uuid' });
  await insert(ADDRESS_AGGREGATE_COLLECTION, [malformed]);

  const report = await applyReviewedPlan();
  const unchanged = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: malformed._id });
  const ledger = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).findOne({
    sourceKind: 'TRANSITIONAL_UUID',
    sourceId: malformed._id.toHexString(),
  });

  assert.equal(report.sourceCounts.malformedAggregates, 1);
  assert.equal(report.quarantined, 1);
  assert.equal(unchanged.aggregateId, malformed.aggregateId);
  assert.equal(ledger.status, 'QUARANTINED');
  assert.equal(ledger.quarantineReason, 'AGGREGATE_ID_UNSUPPORTED_OR_MALFORMED');
  const indexes = await database.collection(ADDRESS_AGGREGATE_COLLECTION).listIndexes().toArray();
  assert.equal(indexes.some(index => index.name === 'uniq_address_aggregate_id'), false);
});

test('missing aggregate identities are durably quarantined and block all UUID updates', async () => {
  const malformedA = { _id: new ObjectId(), ownerUserId: 'owner-a', label: 'A' };
  const malformedB = { _id: new ObjectId(), ownerUserId: 'owner-b', label: 'B' };
  const transitional = createTransitionalAggregate();
  await insert(ADDRESS_AGGREGATE_COLLECTION, [malformedA, malformedB, transitional]);

  const report = await applyReviewedPlan();
  const ledgerCount = await database.collection(ADDRESS_IDENTITY_LEDGER_COLLECTION).countDocuments({
    status: 'QUARANTINED',
    quarantineReason: 'AGGREGATE_ID_UNSUPPORTED_OR_MALFORMED',
  });
  const unchanged = await database.collection(ADDRESS_AGGREGATE_COLLECTION).findOne({ _id: transitional._id });
  const indexes = await database.collection(ADDRESS_AGGREGATE_COLLECTION).listIndexes().toArray();

  assert.equal(report.sourceCounts.malformedAggregates, 2);
  assert.equal(report.quarantined, 2);
  assert.equal(ledgerCount, 2);
  assert.equal(unchanged.aggregateId, transitional.aggregateId);
  assert.equal(indexes.some(index => index.name === 'uniq_address_aggregate_id'), false);
});
