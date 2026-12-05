import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import {
  InboxAdmissionLimitError,
  InboxStorageCapacityError,
  InboxConsumerPolicyRegistry,
  InboxConsumerPolicySchema,
  MongoDomainEventInboxStore,
} from '../src/Shared/EventAudit/index.ts';
import { InboxConsumerCutoverGate } from '../src/Shared/EventAudit/Persistence/InboxConsumerCutoverGate.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

function policy(overrides = {}) {
  return {
    policyId: 'inbox-test-policy',
    policyVersion: 1,
    retention: { mode: 'PERMANENT' },
    requireTenantId: false,
    maxEnvelopeBytes: 64 * 1024,
    admissionWindowSeconds: 60,
    maxEventsPerWindow: 100,
    maxEventsPerTenantWindow: 20,
    maxStoredReceipts: 100,
    maxStoredReceiptsPerTenant: 20,
    ...overrides,
  };
}

function event(overrides = {}) {
  return {
    eventId: randomUUID(),
    eventName: 'Order.Created',
    schemaVersion: 1,
    correlationId: randomUUID(),
    operationId: randomUUID(),
    tenantId: 'tenant-inbox-test',
    module: 'Order',
    occurredAt: new Date().toISOString(),
    payload: { orderRef: randomUUID(), totalMinor: 1250 },
    ...overrides,
  };
}

test('shared Inbox enforces transactional idempotency, identity integrity, quotas and bounded retention', {
  skip: !mongoUri,
  timeout: 30000,
}, async () => {
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i,
    'refusing to run against a database not clearly named as a test database');

  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 30 });
  const database = mongoose.connection.db;
  const store = new MongoDomainEventInboxStore(mongoose.connection);
  const cutover = store.cutoverGate;
  const receipts = database.collection('shared_domain_event_inbox');
  const admission = database.collection('shared_domain_event_inbox_admission');
  const capacity = database.collection('shared_domain_event_inbox_capacity');
  const effects = database.collection('shared_domain_event_inbox_test_effects');
  const consumers = [
    'inbox-idempotency-' + randomUUID(),
    'inbox-quota-' + randomUUID(),
    'inbox-size-' + randomUUID(),
    'inbox-retention-' + randomUUID(),
    'inbox-concurrency-' + randomUUID(),
    'inbox-capacity-' + randomUUID(),
  ];
  const effectIds = [];
  let processingEventId;

  try {
    await store.ensureIndexes();
    for (const consumerName of consumers) {
      await cutover.transition({ consumerName, expectedMode: 'LEGACY', expectedGeneration: 0,
        nextMode: 'QUIESCED', actor: 'integration-test', reason: 'shared inbox test setup',
        reconciliationEvidence: 'fixture:isolated-test-consumer' });
      await cutover.transition({ consumerName, expectedMode: 'QUIESCED', expectedGeneration: 1,
        nextMode: 'SHARED', actor: 'integration-test', reason: 'shared inbox test setup complete',
        reconciliationEvidence: 'fixture:isolated-test-consumer' });
    }

    const firstEvent = event();
    effectIds.push(firstEvent.eventId);
    let applied = 0;
    const first = await store.consume(consumers[0], firstEvent, policy(), async session => {
      applied++;
      await effects.insertOne({ _id: firstEvent.eventId, applied: true }, { session });
    });
    assert.equal(first, 'PROCESSED');

    const reorderedDuplicate = {
      ...firstEvent,
      payload: { totalMinor: 1250, orderRef: firstEvent.payload.orderRef },
    };
    assert.equal(await store.consume(consumers[0], reorderedDuplicate, policy(), async () => {
      applied++;
    }), 'DUPLICATE', 'canonical payload hashing must ignore object key order');
    assert.equal(applied, 1, 'duplicate delivery must not execute local effects again');
    assert.equal(await effects.countDocuments({ _id: firstEvent.eventId }), 1);

    await assert.rejects(() => store.consume(consumers[0], {
      ...firstEvent,
      payload: { ...firstEvent.payload, totalMinor: 999999 },
    }, policy(), async () => undefined), /DOMAIN_EVENT_IDENTITY_CONFLICT/,
    'same eventId with different payload must be rejected');
    await assert.rejects(() => store.consume(consumers[0], {
      ...firstEvent,
      tenantId: 'different-tenant',
    }, policy(), async () => undefined), /DOMAIN_EVENT_IDENTITY_CONFLICT/,
    'same eventId cannot be replayed under another tenant');
    const compactReceipt = await receipts.findOne({ consumerName: consumers[0], eventId: firstEvent.eventId });
    assert.equal(compactReceipt?.payload, undefined, 'Inbox must never persist the full event payload');
    assert.match(compactReceipt?.fingerprint ?? '', /^[0-9a-f]{64}$/);
    assert.equal(compactReceipt?.fingerprintVersion, 1);
    await receipts.updateOne(
      { consumerName: consumers[0], eventId: firstEvent.eventId },
      { $set: { status: 'PROCESSING' } },
    );
    await assert.rejects(
      () => store.consume(consumers[0], firstEvent, policy(), async () => undefined),
      /SHARED_INBOX_RECEIPT_STATE_INVALID/,
      'a non-final receipt must never be acknowledged as a completed duplicate',
    );
    await receipts.updateOne(
      { consumerName: consumers[0], eventId: firstEvent.eventId },
      { $set: { status: 'PROCESSED' } },
    );

    const cyclicPayload = {};
    cyclicPayload.self = cyclicPayload;
    const cyclicEvent = event({ payload: cyclicPayload });
    await assert.rejects(
      () => store.consume(consumers[0], cyclicEvent, policy(), async () => undefined),
      /cyclic values/,
    );
    await assert.rejects(
      () => store.consume(consumers[0], { ...event(), unexpected: 'unfingerprinted-data' }, policy(), async () => undefined),
      /unsupported envelope fields/,
    );

    const rollbackEvent = event();
    const rollbackEffect = 'rollback:' + rollbackEvent.eventId;
    effectIds.push(rollbackEffect);
    await assert.rejects(() => store.consume(consumers[0], rollbackEvent, policy(), async session => {
      await effects.insertOne({ _id: rollbackEffect }, { session });
      throw new Error('INBOX_INJECTED_HANDLER_FAILURE');
    }), /INBOX_INJECTED_HANDLER_FAILURE/);
    assert.equal(await receipts.countDocuments({ consumerName: consumers[0], eventId: rollbackEvent.eventId }), 0,
      'failed transaction must not leave an Inbox receipt');
    assert.equal(await effects.countDocuments({ _id: rollbackEffect }), 0,
      'failed transaction must roll back local effects');
    assert.equal(await store.consume(consumers[0], rollbackEvent, policy(), async session => {
      await effects.insertOne({ _id: rollbackEffect }, { session });
    }), 'PROCESSED', 'failed processing must be safely retryable');

    const concurrentEvent = event();
    const concurrentEffect = 'concurrent:' + concurrentEvent.eventId;
    effectIds.push(concurrentEffect);
    const concurrentResults = await Promise.all(Array.from({ length: 12 }, () =>
      store.consume(consumers[4], concurrentEvent, policy(), async session => {
        await effects.insertOne({ _id: concurrentEffect }, { session });
      }),
    ));
    assert.equal(concurrentResults.filter(result => result === 'PROCESSED').length, 1);
    assert.equal(concurrentResults.filter(result => result === 'DUPLICATE').length, 11);
    assert.equal(await effects.countDocuments({ _id: concurrentEffect }), 1,
      'concurrent duplicates must commit exactly one business effect');

    const quotaPolicy = policy({
      policyId: 'inbox-small-quota',
      maxEventsPerWindow: 2,
      maxEventsPerTenantWindow: 1,
    });
    const tenantOneEvent = event({ tenantId: 'tenant-one' });
    assert.equal(await store.consume(consumers[1], tenantOneEvent, quotaPolicy, async () => undefined), 'PROCESSED');

    const tenantOneOverflow = event({ tenantId: 'tenant-one' });
    await assert.rejects(
      () => store.consume(consumers[1], tenantOneOverflow, quotaPolicy, async () => undefined),
      error => error instanceof InboxAdmissionLimitError && error.scope === 'TENANT',
    );
    assert.equal(await receipts.countDocuments({ consumerName: consumers[1], eventId: tenantOneOverflow.eventId }), 0,
      'rejected quota events must not create receipts');

    const tenantTwoEvent = event({ tenantId: 'tenant-two' });
    assert.equal(await store.consume(consumers[1], tenantTwoEvent, quotaPolicy, async () => undefined), 'PROCESSED');

    const globalOverflow = event({ tenantId: 'tenant-three' });
    await assert.rejects(
      () => store.consume(consumers[1], globalOverflow, quotaPolicy, async () => undefined),
      error => error instanceof InboxAdmissionLimitError && error.scope === 'CONSUMER',
    );
    assert.equal(await receipts.countDocuments({ consumerName: consumers[1], eventId: globalOverflow.eventId }), 0,
      'consumer-wide quota must bound event storage even when tenant IDs rotate');

    const capacityPolicy = policy({
      policyId: 'inbox-lifetime-capacity',
      maxStoredReceipts: 2,
      maxStoredReceiptsPerTenant: 1,
    });
    const capacityOne = event({ tenantId: 'capacity-tenant-one' });
    const capacityTwo = event({ tenantId: 'capacity-tenant-one' });
    const capacityThree = event({ tenantId: 'capacity-tenant-two' });
    const capacityFour = event({ tenantId: 'capacity-tenant-three' });
    assert.equal(await store.consume(consumers[5], capacityOne, capacityPolicy, async () => undefined), 'PROCESSED');
    await assert.rejects(
      () => store.consume(consumers[5], capacityTwo, capacityPolicy, async () => undefined),
      error => error instanceof InboxStorageCapacityError && error.scope === 'TENANT',
    );
    assert.equal(await store.consume(consumers[5], capacityThree, capacityPolicy, async () => undefined), 'PROCESSED');
    await assert.rejects(
      () => store.consume(consumers[5], capacityFour, capacityPolicy, async () => undefined),
      error => error instanceof InboxStorageCapacityError && error.scope === 'CONSUMER',
    );
    assert.equal(await receipts.countDocuments({ consumerName: consumers[5] }), 2,
      'lifetime capacity must cap unique receipt growth, not just per-window rate');

    const oversized = event({ payload: { data: 'x'.repeat(2048) } });
    await assert.rejects(
      () => store.consume(consumers[2], oversized, policy({ maxEnvelopeBytes: 512 }), async () => undefined),
      /INBOX_ENVELOPE_TOO_LARGE/,
    );
    assert.equal(await receipts.countDocuments({ consumerName: consumers[2], eventId: oversized.eventId }), 0);

    const ttlPolicy = policy({
      policyId: 'inbox-short-retention',
      retention: { mode: 'TTL', ttlSeconds: 120, maxRedeliveryWindowSeconds: 60 },
      maxStoredReceipts: 2,
      maxStoredReceiptsPerTenant: 2,
    });
    const staleTtlEvent = event({ occurredAt: new Date(Date.now() - 120_000).toISOString() });
    await assert.rejects(
      () => store.consume(consumers[3], staleTtlEvent, ttlPolicy, async () => undefined),
      /INBOX_EVENT_OUTSIDE_REDELIVERY_WINDOW/,
    );
    const missingTimeTtlEvent = event({ occurredAt: undefined });
    await assert.rejects(
      () => store.consume(consumers[3], missingTimeTtlEvent, ttlPolicy, async () => undefined),
      /INBOX_TTL_REQUIRES_OCCURRED_AT/,
    );
    const ttlEvent = event();
    assert.equal(await store.consume(consumers[3], ttlEvent, ttlPolicy, async () => undefined), 'PROCESSED');
    const permanentEvent = event();
    assert.equal(await store.consume(consumers[3], permanentEvent, policy(), async () => undefined), 'PROCESSED');
    const ttlCapacityOverflow = event();
    await assert.rejects(
      () => store.consume(consumers[3], ttlCapacityOverflow, ttlPolicy, async () => undefined),
      error => error instanceof InboxStorageCapacityError && error.scope === 'CONSUMER',
    );

    await receipts.updateOne(
      { consumerName: consumers[3], eventId: ttlEvent.eventId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await receipts.updateOne(
      { consumerName: consumers[3], eventId: permanentEvent.eventId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    processingEventId = randomUUID();
    await receipts.insertOne({
      consumerName: consumers[3],
      eventId: processingEventId,
      eventName: 'Order.Created',
      schemaVersion: 1,
      tenantId: 'tenant-inbox-test',
      fingerprint: '0'.repeat(64),
      fingerprintVersion: 1,
      status: 'PROCESSING',
      receivedAt: new Date(),
      processedAt: new Date(),
      policyId: ttlPolicy.policyId,
      policyVersion: ttlPolicy.policyVersion,
      retentionMode: 'TTL',
      expiresAt: new Date(Date.now() - 1000),
    });
    const purged = await store.purgeExpiredProcessed({ consumerName: consumers[3], limit: 10 });
    assert.equal(purged, 1, 'only expired PROCESSED TTL receipts may be purged');
    assert.equal(await receipts.countDocuments({ consumerName: consumers[3], eventId: ttlEvent.eventId }), 0);
    assert.equal(await receipts.countDocuments({ consumerName: consumers[3], eventId: permanentEvent.eventId }), 1,
      'PERMANENT receipts cannot be purged');
    assert.equal(await receipts.countDocuments({ consumerName: consumers[3], status: 'PROCESSING' }), 1,
      'in-flight receipts cannot be purged');
    assert.equal(await store.consume(consumers[3], event(), ttlPolicy, async () => undefined), 'PROCESSED',
      'purging an expired TTL receipt must release lifetime capacity atomically');

    const requiredTenantConsumer = 'inbox-tenant-required-' + randomUUID();
    await cutover.transition({ consumerName: requiredTenantConsumer, expectedMode: 'LEGACY', expectedGeneration: 0,
      nextMode: 'QUIESCED', actor: 'integration-test', reason: 'shared inbox test setup',
      reconciliationEvidence: 'fixture:isolated-test-consumer' });
    await cutover.transition({ consumerName: requiredTenantConsumer, expectedMode: 'QUIESCED', expectedGeneration: 1,
      nextMode: 'SHARED', actor: 'integration-test', reason: 'shared inbox test setup complete',
      reconciliationEvidence: 'fixture:isolated-test-consumer' });
    const tenantRequiredEvent = event({ tenantId: undefined });
    await assert.rejects(
      () => store.consume(requiredTenantConsumer, tenantRequiredEvent, policy({ requireTenantId: true }), async () => undefined),
      /INBOX_TENANT_ID_REQUIRED/,
    );

    const registry = new InboxConsumerPolicyRegistry();
    registry.register('orders-ledger-consumer', {
      ...policy(),
      policyId: 'orders-ledger-permanent',
      retention: { mode: 'PERMANENT' },
    });
    assert.equal(registry.resolve('orders-ledger-consumer').retention.mode, 'PERMANENT');
    assert.throws(() => registry.resolve('legacy-unregistered-consumer'), /INBOX_CONSUMER_POLICY_NOT_REGISTERED/);
    assert.equal(InboxConsumerPolicySchema.safeParse({
      ...policy(),
      retention: { mode: 'TTL', ttlSeconds: 119, maxRedeliveryWindowSeconds: 60 },
    }).success, false, 'TTL must exceed the replay/redelivery horizon');
    assert.equal(InboxConsumerPolicySchema.safeParse({
      ...policy(),
      maxEventsPerWindow: 5,
      maxEventsPerTenantWindow: 6,
    }).success, false, 'tenant quota cannot exceed global quota');
  } finally {
    await receipts.deleteMany({ consumerName: { $in: consumers } }).catch(() => undefined);
    await admission.deleteMany({ consumerName: { $in: consumers } }).catch(() => undefined);
    await capacity.deleteMany({ consumerName: { $in: consumers } }).catch(() => undefined);
    await mongoose.connection.collection('shared_event_inbox_cutover_state').deleteMany({ $or: [ { consumerName: { $in: consumers } }, { consumerName: { $regex: /^inbox-tenant-required-/ } } ] }).catch(() => undefined);
    await mongoose.connection.collection('shared_event_inbox_cutover_audit').deleteMany({ $or: [ { consumerName: { $in: consumers } }, { consumerName: { $regex: /^inbox-tenant-required-/ } } ] }).catch(() => undefined);
    await effects.deleteMany({ _id: { $in: effectIds } }).catch(() => undefined);
    await mongoose.disconnect();
  }
});
