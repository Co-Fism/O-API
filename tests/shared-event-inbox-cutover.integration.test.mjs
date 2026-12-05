import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { InboxConsumerCutoverGate } from '../src/Shared/EventAudit/Persistence/InboxConsumerCutoverGate.ts';
import { MongoDomainEventInboxService } from '../src/Shared/Events/MongoDomainEventInbox.service.ts';
import { MongoDomainEventInboxStore } from '../src/Shared/EventAudit/Persistence/MongoDomainEventInboxStore.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI || process.env.MONGO_URI;
test('Inbox cutover gate serializes Legacy/Shared execution and transitions with Mongo transaction conflicts', {
  skip: !mongoUri, timeout: 30000,
}, async () => {
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing non-test database');
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 30 });
  const consumer = 'cutover-' + randomUUID();
  const gate = new InboxConsumerCutoverGate(mongoose.connection);
  const legacy = new MongoDomainEventInboxService(mongoose.connection);
  const shared = new MongoDomainEventInboxStore(mongoose.connection);
  const stateCollection = mongoose.connection.collection('shared_event_inbox_cutover_state');
  const legacyReceipts = mongoose.connection.collection('domain_event_inbox');
  const sharedReceipts = mongoose.connection.collection('shared_domain_event_inbox');
  try {
    await gate.ensureIndexes();
    await legacy.onModuleInit();
    await shared.ensureIndexes();
    assert.equal((await gate.getState(consumer)).mode, 'LEGACY');
    const legacyEvent = { eventId: randomUUID(), eventName: 'Order.Created', schemaVersion: 1 };
    assert.equal(await legacy.consume(consumer, legacyEvent, async () => undefined), 'PROCESSED');
    await assert.rejects(() => shared.consume(consumer, {
      ...legacyEvent, operationId: randomUUID(), tenantId: 'tenant-a',
      occurredAt: new Date().toISOString(), payload: { id: randomUUID() },
    }, { policyId: 'test', policyVersion: 1, requireTenantId: false, maxEnvelopeBytes: 4096,
      maxEventsPerWindow: 100, maxEventsPerTenantWindow: 100, admissionWindowSeconds: 60,
      maxStoredReceipts: 100, maxStoredReceiptsPerTenant: 100, retention: { mode: 'PERMANENT' } },
    async () => undefined), /INBOX_CUTOVER_MODE_BLOCKED/);

    let state = await gate.transition({ consumerName: consumer, expectedMode: 'LEGACY',
      expectedGeneration: 0, nextMode: 'QUIESCED', actor: 'integration-test',
      reason: 'pause legacy before reconciliation', reconciliationEvidence: 'fixture:legacy-inventory-complete' });
    assert.equal(state.mode, 'QUIESCED');
    await assert.rejects(() => legacy.consume(consumer, { ...legacyEvent, eventId: randomUUID() }, async () => undefined),
      /INBOX_CUTOVER_MODE_BLOCKED/);
    await assert.rejects(() => gate.transition({ consumerName: consumer, expectedMode: 'QUIESCED',
      expectedGeneration: 0, nextMode: 'SHARED', actor: 'integration-test', reason: 'stale CAS',
      reconciliationEvidence: 'fixture:stale' }), /INBOX_CUTOVER_CAS_CONFLICT/);

    state = await gate.transition({ consumerName: consumer, expectedMode: 'QUIESCED',
      expectedGeneration: 1, nextMode: 'SHARED', actor: 'integration-test',
      reason: 'reconciliation accepted', reconciliationEvidence: 'fixture:shared-empty-parity-verified' });
    assert.equal(state.mode, 'SHARED');
    await assert.rejects(() => legacy.consume(consumer, { ...legacyEvent, eventId: randomUUID() }, async () => undefined),
      /INBOX_CUTOVER_MODE_BLOCKED/);
    const sharedEvent = { eventId: randomUUID(), eventName: 'Order.Created', schemaVersion: 1,
      operationId: randomUUID(), tenantId: 'tenant-a', occurredAt: new Date().toISOString(), payload: { id: randomUUID() } };
    const policy = { policyId: 'cutover-test', policyVersion: 1, requireTenantId: true,
      maxEnvelopeBytes: 4096, maxEventsPerWindow: 100, maxEventsPerTenantWindow: 100,
      admissionWindowSeconds: 60, maxStoredReceipts: 100, maxStoredReceiptsPerTenant: 100,
      retention: { mode: 'PERMANENT' } };
    assert.equal(await shared.consume(consumer, sharedEvent, policy, async () => undefined), 'PROCESSED');

    const session = await mongoose.startSession();
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    let entered;
    const enteredPromise = new Promise(resolve => { entered = resolve; });
    const inFlight = session.withTransaction(async () => {
      await gate.assertMode(session, consumer, 'SHARED');
      entered();
      await blocked;
    });
    await enteredPromise;
    const transition = gate.transition({ consumerName: consumer, expectedMode: 'SHARED',
      expectedGeneration: 2, nextMode: 'QUIESCED', actor: 'integration-test',
      reason: 'prove in-flight fencing', reconciliationEvidence: 'fixture:drain' });
    await new Promise(resolve => setTimeout(resolve, 50));
    release();
    await Promise.all([inFlight, transition]);
    await session.endSession();
    assert.equal((await gate.getState(consumer)).mode, 'QUIESCED');
    assert.equal(await legacyReceipts.countDocuments({ consumerName: consumer }), 1);
    assert.equal(await sharedReceipts.countDocuments({ consumerName: consumer }), 1);
    assert.equal(await stateCollection.countDocuments({ consumerName: consumer }), 1);
    const audit = await mongoose.connection.collection('shared_event_inbox_cutover_audit')
      .find({ consumerName: consumer }).sort({ generation: 1 }).toArray();
    assert.deepEqual(audit.map(row => row.mode), ['QUIESCED', 'SHARED', 'QUIESCED']);
  } finally {
    await legacyReceipts.deleteMany({ consumerName: consumer });
    await sharedReceipts.deleteMany({ consumerName: consumer });
    await mongoose.connection.collection('shared_event_inbox_cutover_audit').deleteMany({ consumerName: consumer });
    await stateCollection.deleteMany({ consumerName: consumer });
    await mongoose.connection.collection('shared_domain_event_inbox_admission').deleteMany({ consumerName: consumer });
    await mongoose.connection.collection('shared_domain_event_inbox_capacity').deleteMany({ consumerName: consumer });
    await mongoose.disconnect();
  }
});
