import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  createDomainEventEnvelope,
  MongoDomainEventOutboxStore,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

test('shared Outbox recovers after a real Mongoose connection interruption without losing its durable event', {
  timeout: 25_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; this integration test must not silently skip');
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');

  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 1500,
    maxPoolSize: 10,
  }).asPromise();
  const store = new MongoDomainEventOutboxStore(connection);
  const tenantId = 'tenant-test-' + randomUUID();
  const event = createDomainEventEnvelope({
    module: 'Reliability',
    eventName: 'Reliability.MongoReconnect',
    schemaVersion: 1,
    tenantId,
    payload: { probeId: randomUUID() },
  });
  const retention = {
    policyId: 'mongo-reconnect-permanent',
    policyVersion: 1,
    mode: 'PERMANENT',
    ttlSeconds: null,
    retentionScore: '0',
    legalHold: false,
    expiresAt: null,
  };

  try {
    await store.ensureIndexes();
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => store.append(event, retention, session));
    } finally {
      await session.endSession();
    }

    // Close the actual Mongoose topology, not a mocked persistence port.
    await connection.close();
    await assert.rejects(
      () => store.claimNext({ tenantId, leaseMs: 5000 }),
      'claim must fail while the database connection is unavailable',
    );

    await connection.openUri(mongoUri, {
      serverSelectionTimeoutMS: 5000,
      maxPoolSize: 10,
    });
    await connection.db.admin().command({ ping: 1 });

    const recovered = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.ok(recovered, 'the same store instance must work after the connection is re-established');
    assert.equal(recovered.event.eventId, event.eventId);
    assert.equal(await store.acknowledge(recovered), true);

    const stored = await connection.collection('shared_domain_event_outbox')
      .findOne({ tenantId, eventId: event.eventId });
    assert.equal(stored.status, 'PUBLISHED');
  } finally {
    await connection.collection('shared_domain_event_outbox').deleteMany({ tenantId }).catch(() => undefined);
    await connection.collection('shared_domain_event_delivery_attempts').deleteMany({ eventId: event.eventId }).catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
});
