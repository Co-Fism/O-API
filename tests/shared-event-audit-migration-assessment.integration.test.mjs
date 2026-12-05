import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

test('read-only Inbox migration assessment identifies legacy, overlap and shared-only consumers without mutation', { skip: !mongoUri, timeout: 30000 }, async () => {
  const databaseName = new URL(mongoUri).pathname.replace(/^\\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing non-test database');
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 10 });
  const database = mongoose.connection.db;
  const suffix = randomUUID();
  const legacyOnly = 'legacy-only-' + suffix;
  const overlapName = 'overlap-' + suffix;
  const sharedOnly = 'shared-only-' + suffix;
  const legacy = database.collection('domain_event_inbox');
  const shared = database.collection('shared_domain_event_inbox');
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await legacy.insertMany([
      { consumerName: legacyOnly, eventId: ids[0], eventName: 'Test.Event', schemaVersion: 1 },
      { consumerName: overlapName, eventId: ids[1], eventName: 'Test.Event', schemaVersion: 1 },
    ]);
    await shared.insertMany([
      { consumerName: overlapName, eventId: ids[1], eventName: 'Test.Event', schemaVersion: 1 },
      { consumerName: sharedOnly, eventId: ids[2], eventName: 'Test.Event', schemaVersion: 1 },
    ]);
    const before = { legacy: await legacy.countDocuments({ consumerName: { $in: [legacyOnly, overlapName] } }), shared: await shared.countDocuments({ consumerName: { $in: [overlapName, sharedOnly] } }) };
    const output = execFileSync(process.execPath, ['scripts/audit-shared-event-inbox-migration.mjs'], { encoding: 'utf8', env: { ...process.env, MONGO_URI: mongoUri } });
    const report = JSON.parse(output);
    const byName = new Map(report.consumers.map(item => [item.consumerName, item]));
    assert.equal(byName.get(legacyOnly)?.status, 'LEGACY_RECEIPTS_REMAIN');
    assert.equal(byName.get(overlapName)?.status, 'OVERLAP_REQUIRES_REVIEW');
    assert.equal(byName.get(overlapName)?.overlapCount, 1);
    assert.equal(byName.get(sharedOnly)?.status, 'SHARED_ONLY');
    assert.equal(report.readOnly, true);
    assert.equal(report.sharedInboxUniqueIndexReady, true);
    assert.deepEqual({ legacy: await legacy.countDocuments({ consumerName: { $in: [legacyOnly, overlapName] } }), shared: await shared.countDocuments({ consumerName: { $in: [overlapName, sharedOnly] } }) }, before, 'assessment must not mutate receipt history');
  } finally {
    await legacy.deleteMany({ consumerName: { $in: [legacyOnly, overlapName] } }).catch(() => undefined);
    await shared.deleteMany({ consumerName: { $in: [overlapName, sharedOnly] } }).catch(() => undefined);
    await mongoose.disconnect();
  }
});
