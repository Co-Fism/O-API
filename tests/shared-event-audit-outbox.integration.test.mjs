import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  createDomainEventEnvelope,
  DomainEventSchemaRegistry,
  MongoDomainEventOutboxStore,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

test('shared Mongo outbox proves transaction atomicity, competing claims, fencing and retention guards', {
  skip: !mongoUri,
  timeout: 30000,
}, async () => {
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 20 });
  const store = new MongoDomainEventOutboxStore(mongoose.connection);
  const db = mongoose.connection.db;
  const aggregate = db.collection('shared_outbox_atomicity_fixture');
  const outbox = db.collection('shared_domain_event_outbox');
  const attempts = db.collection('shared_domain_event_delivery_attempts');
  const tenantId = 'tenant-test-' + randomUUID();
  const registry = new DomainEventSchemaRegistry();
  const attemptEventIds = [];

  try {
    registry.register('User.LoginRecorded', 1, z.object({ userRef: z.string() }).strict(), {
      retentionPolicy: { policyId: 'login-ephemeral', policyVersion: 1, mode: 'TTL', ttlSeconds: 1, retentionScore: '10' },
    });
    registry.register('User.SecuritySignal', 1, z.object({ signalRef: z.string() }).strict(), {
      retentionPolicy: { policyId: 'security-held', policyVersion: 1, mode: 'TTL', ttlSeconds: 1, retentionScore: '999999999999999999999999999999999999999999', legalHold: true },
    });
    registry.register('Order.Created', 1, z.object({ orderRef: z.string() }).strict(), {
      retentionPolicy: { policyId: 'orders-permanent', policyVersion: 1, mode: 'PERMANENT', retentionScore: '999999999999999999999999999999999999999999' },
    });
    await store.ensureIndexes();
    await aggregate.deleteMany({ tenantId });
    await outbox.deleteMany({ tenantId });

    const login = registry.parse(createDomainEventEnvelope({
      module: 'Identity', eventName: 'User.LoginRecorded', schemaVersion: 1,
      tenantId, payload: { userRef: 'user-1' }, occurredAt: new Date(Date.now() - 5000),
    }));
    attemptEventIds.push(login.eventId);
    const loginRetention = registry.resolveRetentionPolicy(login.eventName, login.schemaVersion, new Date(login.occurredAt));
    assert.equal(loginRetention.mode, 'TTL');
    assert.ok(loginRetention.expiresAt instanceof Date);

    const abortedSession = await mongoose.startSession();
    try {
      await assert.rejects(() => abortedSession.withTransaction(async () => {
        await aggregate.insertOne({ tenantId, marker: 'must-rollback' }, { session: abortedSession });
        await store.append(login, loginRetention, abortedSession);
        throw new Error('INJECTED_TRANSACTION_ABORT');
      }), /INJECTED_TRANSACTION_ABORT/);
    } finally {
      await abortedSession.endSession();
    }
    assert.equal(await aggregate.countDocuments({ tenantId }), 0, 'business mutation must roll back');
    assert.equal(await outbox.countDocuments({ tenantId }), 0, 'outbox append must roll back with business mutation');

    const committedSession = await mongoose.startSession();
    try {
      await committedSession.withTransaction(async () => {
        await aggregate.insertOne({ tenantId, marker: 'committed' }, { session: committedSession });
        await store.append(login, loginRetention, committedSession);
      });
    } finally {
      await committedSession.endSession();
    }
    assert.equal(await aggregate.countDocuments({ tenantId }), 1);
    assert.equal(await outbox.countDocuments({ tenantId, eventId: login.eventId }), 1);

    const claims = await Promise.all(Array.from({ length: 24 }, () => store.claimNext({ tenantId, leaseMs: 1000 })));
    const loginClaims = claims.filter(item => item?.event.eventId === login.eventId);
    assert.equal(loginClaims.length, 1, 'competing workers must atomically claim a given event only once');
    const firstClaim = loginClaims[0];
    assert.notEqual(firstClaim.attemptId, firstClaim.leaseToken, 'attempt identity and lease fencing token must be distinct');
    // Exercise the Outbox lease/identity side of an acceptance gap; the real Redis broker and OS-process death boundary is proven in shared-event-audit-redis-stream.integration.test.mjs.
    const acceptedEventIds = [firstClaim.event.eventId];
    await new Promise(resolve => setTimeout(resolve, 1100));
    const recovered = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.equal(recovered?.event.eventId, login.eventId, 'expired lease must be reclaimable');
    acceptedEventIds.push(recovered.event.eventId);
    assert.deepEqual(acceptedEventIds, [login.eventId, login.eventId],
      'redelivery after acceptance-before-ack must retain the same logical event identity');
    assert.notEqual(recovered.leaseToken, firstClaim.leaseToken);
    assert.ok(recovered.leaseGeneration > firstClaim.leaseGeneration);
    assert.notEqual(recovered.attemptId, firstClaim.attemptId, 'each recovery claim must receive a fresh attempt identity');
    assert.equal(await attempts.countDocuments({ eventId: login.eventId, outcome: 'ABANDONED' }), 1,
      'expired in-flight attempt must be durably marked ABANDONED before recovery');
    assert.equal(await attempts.countDocuments({ eventId: login.eventId, outcome: 'STARTED' }), 1,
      'the recovered delivery attempt must be durably recorded');
    assert.equal(await store.acknowledge(firstClaim), false, 'stale worker must not acknowledge a newer lease');
    assert.equal(await store.acknowledge(recovered), true, 'current lease owner may acknowledge');
    assert.equal(await attempts.countDocuments({ eventId: login.eventId, outcome: 'SUCCEEDED' }), 1,
      'outbox acknowledgement and successful attempt completion must commit together');

    const retryEvent = registry.parse(createDomainEventEnvelope({
      module: 'Identity', eventName: 'User.LoginRecorded', schemaVersion: 1,
      tenantId, payload: { userRef: 'user-2' },
    }));
    attemptEventIds.push(retryEvent.eventId);
    const retrySession = await mongoose.startSession();
    try {
      await retrySession.withTransaction(async () => store.append(
        retryEvent,
        registry.resolveRetentionPolicy(retryEvent.eventName, retryEvent.schemaVersion, new Date(retryEvent.occurredAt)),
        retrySession,
      ));
    } finally {
      await retrySession.endSession();
    }
    const retryClaim = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.equal(retryClaim?.event.eventId, retryEvent.eventId);
    const retryAt = new Date(Date.now() + 2000);
    assert.equal(await store.reschedule(retryClaim, { availableAt: retryAt, errorCode: 'TEMPORARY_TRANSPORT_FAILURE' }), true);
    assert.equal(await store.claimNext({ tenantId, leaseMs: 5000 }), null,
      'rescheduled event must not be claimed before its durable availableAt time');
    const finalClaim = await store.claimNext({ tenantId, now: retryAt, leaseMs: 5000 });
    assert.equal(finalClaim?.event.eventId, retryEvent.eventId);
    assert.equal(await store.markFailed(finalClaim, 'RETRY_BUDGET_EXHAUSTED'), true);
    assert.equal(await store.claimNext({ tenantId, now: new Date(Date.now() + 60_000), leaseMs: 5000 }), null,
      'FAILED is terminal and must not re-enter automatic claims');

    const crashEvent = registry.parse(createDomainEventEnvelope({
      module: 'Identity', eventName: 'User.LoginRecorded', schemaVersion: 1,
      tenantId, payload: { userRef: 'user-crash-recovery' },
    }));
    attemptEventIds.push(crashEvent.eventId);
    const crashSession = await mongoose.startSession();
    try {
      await crashSession.withTransaction(async () => store.append(
        crashEvent,
        registry.resolveRetentionPolicy(crashEvent.eventName, crashEvent.schemaVersion, new Date(crashEvent.occurredAt)),
        crashSession,
      ));
    } finally {
      await crashSession.endSession();
    }
    const finalBudgetClaim = await store.claimNext({ tenantId, leaseMs: 1000, maxAttempts: 1 });
    assert.equal(finalBudgetClaim?.event.eventId, crashEvent.eventId);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(await store.claimNext({ tenantId, leaseMs: 5000, maxAttempts: 1 }), null,
      'a crashed final attempt must be terminalized rather than claimed beyond the retry budget');
    const crashedRow = await outbox.findOne({ tenantId, eventId: crashEvent.eventId });
    assert.equal(crashedRow?.status, 'FAILED');
    assert.equal(crashedRow?.lastErrorCode, 'RETRY_BUDGET_EXHAUSTED');
    assert.equal(await attempts.countDocuments({ eventId: crashEvent.eventId, outcome: 'ABANDONED' }), 1);

    const order = registry.parse(createDomainEventEnvelope({
      module: 'Order', eventName: 'Order.Created', schemaVersion: 1,
      tenantId, payload: { orderRef: 'order-1' }, occurredAt: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000),
    }));
    attemptEventIds.push(order.eventId);
    const orderSession = await mongoose.startSession();
    try {
      await orderSession.withTransaction(async () => store.append(
        order, registry.resolveRetentionPolicy(order.eventName, order.schemaVersion, new Date(order.occurredAt)), orderSession,
      ));
    } finally {
      await orderSession.endSession();
    }
    const orderClaim = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.equal(orderClaim?.event.eventId, order.eventId);
    assert.equal(await store.acknowledge(orderClaim), true);

    const held = registry.parse(createDomainEventEnvelope({
      module: 'Identity', eventName: 'User.SecuritySignal', schemaVersion: 1,
      tenantId, payload: { signalRef: 'security-incident-1' }, occurredAt: new Date(Date.now() - 5000),
    }));
    attemptEventIds.push(held.eventId);
    const heldSession = await mongoose.startSession();
    try {
      await heldSession.withTransaction(async () => store.append(
        held, registry.resolveRetentionPolicy(held.eventName, held.schemaVersion, new Date(held.occurredAt)), heldSession,
      ));
    } finally {
      await heldSession.endSession();
    }
    const heldClaim = await store.claimNext({ tenantId, leaseMs: 5000 });
    assert.equal(heldClaim?.event.eventId, held.eventId);
    assert.equal(await store.acknowledge(heldClaim), true);

    const purged = await store.purgeExpiredPublished({ tenantId, now: new Date(), limit: 20 });
    assert.equal(purged, 1, 'only the expired, published TTL event without legal hold should be purged');
    assert.equal(await outbox.countDocuments({ tenantId, eventId: login.eventId }), 0);
    assert.equal(await outbox.countDocuments({ tenantId, eventId: retryEvent.eventId, status: 'FAILED' }), 1,
      'FAILED events must be retained for investigation and controlled replay');
    assert.equal(await outbox.countDocuments({ tenantId, eventId: order.eventId }), 1,
      'PERMANENT events must never be removed by retention cleanup');
    assert.equal(await outbox.countDocuments({ tenantId, eventId: held.eventId }), 1,
      'legal hold must block deletion even after TTL expiry and successful publication');
    assert.equal(await attempts.countDocuments({ eventId: login.eventId }), 0,
      'purging an expired event must atomically purge its delivery-attempt metadata');
  } finally {
    await aggregate.deleteMany({ tenantId }).catch(() => undefined);
    await outbox.deleteMany({ tenantId }).catch(() => undefined);
    await attempts.deleteMany({ eventId: { $in: attemptEventIds } }).catch(() => undefined);
    await mongoose.disconnect();
  }
});
