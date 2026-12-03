import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  createDomainEventEnvelope,
  MongoDomainEventOutboxStore,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

test('shared Outbox survives a real three-member MongoDB primary stepdown and driver failover', {
  timeout: 40_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; this failover test must not silently skip');
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');

  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 10_000,
    heartbeatFrequencyMS: 500,
    maxPoolSize: 20,
    retryWrites: true,
  }).asPromise();
  const store = new MongoDomainEventOutboxStore(connection);
  const tenantId = 'tenant-test-' + randomUUID();
  const event = createDomainEventEnvelope({
    module: 'Reliability',
    eventName: 'Reliability.MongoPrimaryFailover',
    schemaVersion: 1,
    tenantId,
    payload: { probeId: randomUUID() },
  });
  const retention = {
    policyId: 'mongo-primary-failover-permanent',
    policyVersion: 1,
    mode: 'PERMANENT',
    ttlSeconds: null,
    retentionScore: '0',
    legalHold: false,
    expiresAt: null,
  };

  try {
    const initialStatus = await connection.db.admin().command({ replSetGetStatus: 1 });
    assert.equal(initialStatus.members.length, 3, 'the test must run against a real three-member replica set');
    const originalPrimary = initialStatus.members.find(member => member.stateStr === 'PRIMARY');
    assert.ok(originalPrimary, 'replica set must have an elected primary');
    assert.equal(initialStatus.members.filter(member => member.stateStr === 'PRIMARY').length, 1);

    await store.ensureIndexes();
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => store.append(event, retention, session));
    } finally {
      await session.endSession();
    }

    // Force a real primary stepdown. The command may close its own socket while
    // the election starts; that network error is expected and is not swallowed
    // as proof. The new primary identity below is the actual failover assertion.
    await connection.db.admin().command({ replSetStepDown: 60, force: true }).catch(() => undefined);

    const deadline = Date.now() + 25_000;
    let newPrimary = null;
    while (!newPrimary && Date.now() < deadline) {
      try {
        const hello = await connection.db.admin().command({ hello: 1 });
        if (hello.isWritablePrimary && hello.me && hello.me !== originalPrimary.name) {
          newPrimary = hello.me;
        }
      } catch {
        // During election there may be no writable primary; keep polling within
        // a hard deadline rather than converting an outage into a passing test.
      }
      if (!newPrimary) await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(newPrimary, 'driver must discover a different writable primary after stepdown');

    const afterStatus = await connection.db.admin().command({ replSetGetStatus: 1 });
    assert.equal(afterStatus.members.length, 3);
    assert.equal(afterStatus.members.filter(member => member.stateStr === 'PRIMARY').length, 1);
    assert.equal(afterStatus.members.find(member => member.stateStr === 'PRIMARY').name, newPrimary);

    // Reuse the exact same Mongoose Connection and Outbox store after failover.
    const claim = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.ok(claim, 'durable Outbox event must remain claimable after primary election');
    assert.equal(claim.event.eventId, event.eventId);
    assert.equal(await store.acknowledge(claim), true,
      'transactional acknowledgement must succeed through the newly elected primary');

    const stored = await connection.collection('shared_domain_event_outbox')
      .findOne({ tenantId, eventId: event.eventId });
    assert.equal(stored.status, 'PUBLISHED');
    const attempt = await connection.collection('shared_domain_event_delivery_attempts')
      .findOne({ attemptId: claim.attemptId });
    assert.equal(attempt.outcome, 'SUCCEEDED');
  } finally {
    await connection.collection('shared_domain_event_outbox').deleteMany({ tenantId }).catch(() => undefined);
    await connection.collection('shared_domain_event_delivery_attempts').deleteMany({ eventId: event.eventId }).catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});
