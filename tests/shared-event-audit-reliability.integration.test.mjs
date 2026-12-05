import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import {
  createReliabilitySignal,
  MongoReliabilitySignalStore,
  MongoReliabilitySignalRecorder,
  ReliabilityIncidentControlService,
  MongoReliabilityAlertOutbox,
  ReliabilityAlertDeliveryWorker,
  MongoReliabilityReadAuditStore,
  ReliabilityIncidentReadService,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;

test('reliability signal journal is append-only, idempotent, privacy-bounded and transactionally projected', {
  skip: !mongoUri,
  timeout: 30000,
}, async () => {
  const databaseName = new URL(mongoUri).pathname.slice(1);
  assert.match(databaseName, /(^|_)test($|_)/i,
    'refusing to run against a database not clearly named as a test database');
  await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 20 });
  const db = mongoose.connection.db;
  const signals = db.collection('shared_reliability_signals');
  const incidents = db.collection('shared_reliability_incidents');
  const alerts = db.collection('shared_reliability_alert_outbox');
  const readAudit = db.collection('shared_reliability_read_audit');
  const store = new MongoReliabilitySignalStore(mongoose.connection);
  const recorder = new MongoReliabilitySignalRecorder(mongoose.connection, store);
  const eventId = '11111111-1111-4111-8111-111111111111';
  const operationId = '22222222-2222-4222-8222-222222222222';
  const makeSignal = (severity, signalId, details = { attempt: 1 }, occurredAt = new Date('2026-12-04T10:00:00.000Z')) => createReliabilitySignal({
    signalId,
    category: 'DELIVERY',
    severity,
    source: 'SharedEvent.OutboxDispatcher',
    errorCode: 'PUBLISH_TIMEOUT',
    eventId,
    operationId,
    correlationId: 'reliability-test-correlation',
    tenantId: 'reliability-test-tenant',
    subjectId: eventId,
    occurredAt,
    details,
  });

  try {
    await store.ensureIndexes();
    const first = makeSignal('WARNING', '33333333-3333-4333-8333-333333333331');
    const second = makeSignal('CRITICAL', '33333333-3333-4333-8333-333333333332', { attempt: 2 }, new Date('2026-12-04T10:00:01.000Z'));

    const append = async signal => {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          result = await store.append(signal, session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    };

    const rollback = await mongoose.startSession();
    try {
      await assert.rejects(() => rollback.withTransaction(async () => {
        await store.append(first, rollback);
        throw new Error('RELIABILITY_TEST_ABORT');
      }), /RELIABILITY_TEST_ABORT/);
    } finally {
      await rollback.endSession();
    }
    assert.equal(await signals.countDocuments({ eventId }), 0);
    assert.equal(await incidents.countDocuments({ eventId }), 0);

    assert.deepEqual(await append(first), { duplicate: false, incidentKey: first.incidentKey });
    assert.deepEqual(await append(first), { duplicate: true, incidentKey: first.incidentKey });
    assert.deepEqual(await append(second), { duplicate: false, incidentKey: second.incidentKey });
    assert.equal(await alerts.countDocuments({ incidentKey: first.incidentKey }), 1,
      'critical threshold crossing must enqueue one durable alert in the same transaction');
    const alertOutbox = new MongoReliabilityAlertOutbox(mongoose.connection);
    await alertOutbox.ensureIndexes();
    const delivery = new ReliabilityAlertDeliveryWorker(
      alertOutbox,
      { async send(alert) { assert.equal(alert.alertId.length, 64); assert.equal(alert.severity, 'CRITICAL'); } },
      { workerId: 'reliability-alert-worker-1', random: () => 0.5 },
    );
    const deliveryResult = await delivery.pollOnce();
    assert.deepEqual(deliveryResult, { claimed: 1, published: 1, retried: 0, dead: 0, stale: 0 });
    assert.equal((await alertOutbox.countByStatus()).PUBLISHED, 1);

    const [incident] = await store.listIncidents({
      scope: { tenantId: 'reliability-test-tenant' },
      minimumSeverity: 'CRITICAL',
      limit: 10,
    });
    assert.ok(incident);
    assert.equal(incident.incidentKey, first.incidentKey);
    assert.equal(incident.occurrenceCount, 2);
    assert.equal(incident.severity, 'CRITICAL');
    assert.equal(incident.status, 'OPEN');

    const history = await store.listSignals({ incidentKey: first.incidentKey, scope: { tenantId: 'reliability-test-tenant' }, limit: 10 });
    assert.equal(history.length, 2);
    const globalHistory = await store.listSignals({
      incidentKey: first.incidentKey,
      scope: { global: true },
      limit: 10,
    });
    assert.equal(globalHistory.length, 2, 'explicit global scope must include tenant-owned records');
    assert.ok((await store.listIncidents({
      scope: { global: true },
      minimumSeverity: 'CRITICAL',
      limit: 100,
    })).some(item => item.incidentKey === first.incidentKey));
    assert.ok(history.every(signal => !('signalHash' in signal) && !('_id' in signal) && !('occurredAtDate' in signal)));
    assert.deepEqual(history.map(signal => signal.signalId), [first.signalId, second.signalId]);
    assert.equal((await store.listSignals({
      incidentKey: first.incidentKey,
      scope: { tenantId: 'another-tenant' },
      limit: 10,
    })).length, 0, 'tenant-scoped history must not cross tenant boundaries');

    const recordedA = await recorder.record({
      category: 'WORKER',
      severity: 'WARNING',
      source: 'SharedEvent.TestWorker',
      errorCode: 'WORKER_RUNTIME_FAILURE',
      tenantId: 'reliability-test-tenant',
      subjectId: 'worker-1',
      occurredAt: new Date('2026-12-04T10:01:00.000Z'),
      details: { consecutiveFailures: 1 },
    }, 'stable-worker-occurrence-1');
    const recordedB = await recorder.record({
      category: 'WORKER',
      severity: 'WARNING',
      source: 'SharedEvent.TestWorker',
      errorCode: 'WORKER_RUNTIME_FAILURE',
      tenantId: 'reliability-test-tenant',
      subjectId: 'worker-1',
      occurredAt: new Date('2026-12-04T10:02:00.000Z'),
      details: { consecutiveFailures: 1 },
    }, 'stable-worker-occurrence-1');
    assert.equal(recordedB.signalId, recordedA.signalId);
    assert.equal(recordedB.occurredAt, recordedA.occurredAt);
    assert.equal(await signals.countDocuments({ signalId: recordedA.signalId }), 1);

    const authorizedActions = [];
    const control = new ReliabilityIncidentControlService(
      mongoose.connection,
      store,
      {
        async authorizeAndResolveActor(input) {
          authorizedActions.push(input.action);
          assert.equal(input.principal.subject, 'verified-ops-admin');
          assert.equal(input.scope.tenantId, 'reliability-test-tenant');
          return { actorId: 'ops-admin-1' };
        },
      },
    );
    const acknowledgeCommand = {
      commandId: '44444444-4444-4444-8444-444444444441',
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      principal: { subject: 'verified-ops-admin' },
      actorId: 'forged-body-actor',
      reasonCode: 'INVESTIGATED',
      expectedRevision: 2,
      occurredAt: new Date('2026-12-04T10:03:00.000Z'),
    };
    const acknowledged = await control.acknowledge(acknowledgeCommand);
    assert.equal(acknowledged.duplicate, false);
    assert.equal(acknowledged.action.toStatus, 'ACKNOWLEDGED');
    assert.equal(acknowledged.action.actorId, 'ops-admin-1', 'audit actor must be resolved by the trusted authorizer, not request input');
    assert.equal(acknowledged.action.revision, 3);

    const acknowledgedDuplicate = await control.acknowledge({
      ...acknowledgeCommand,
      occurredAt: new Date('2026-12-04T10:04:00.000Z'),
    });
    assert.equal(acknowledgedDuplicate.duplicate, true);
    assert.equal(acknowledgedDuplicate.action.occurredAt.toISOString(), '2026-12-04T10:03:00.000Z');

    const resolved = await control.resolve({
      commandId: '44444444-4444-4444-8444-444444444442',
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      principal: { subject: 'verified-ops-admin' },
      reasonCode: 'MITIGATED',
      expectedRevision: 3,
      occurredAt: new Date('2026-12-04T10:05:00.000Z'),
    });
    assert.equal(resolved.action.toStatus, 'RESOLVED');
    assert.equal(resolved.action.revision, 4);
    assert.deepEqual(authorizedActions, ['ACKNOWLEDGE', 'ACKNOWLEDGE', 'RESOLVE']);

    const actionHistory = await store.listIncidentActions({
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      limit: 10,
    });
    assert.equal(actionHistory.length, 2);
    assert.ok(actionHistory.every(action => !('_id' in action) && !('actionHash' in action)));

    const [resolvedIncident] = await store.listIncidents({
      scope: { tenantId: 'reliability-test-tenant' },
      minimumSeverity: 'CRITICAL',
      limit: 10,
    });
    assert.equal(resolvedIncident.status, 'RESOLVED');
    assert.equal(resolvedIncident.revision, 4);

    const readAuditStore = new MongoReliabilityReadAuditStore(mongoose.connection);
    await readAuditStore.ensureIndexes();
    const readService = new ReliabilityIncidentReadService(
      store,
      readAuditStore,
      {
        async authorizeAndResolveActor(input) {
          assert.equal(input.principal.subject, 'verified-ops-reader');
          if (input.scope.global === true) throw new Error('GLOBAL_RELIABILITY_READ_FORBIDDEN');
          return { actorId: 'ops-reader-1' };
        },
      },
    );
    const auditedIncidents = await readService.listIncidents({
      scope: { tenantId: 'reliability-test-tenant' },
      minimumSeverity: 'CRITICAL',
      limit: 10,
    }, { subject: 'verified-ops-reader' });
    assert.equal(auditedIncidents.length, 1);
    const auditedSignals = await readService.listSignals({
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      limit: 10,
    }, { subject: 'verified-ops-reader' });
    assert.equal(auditedSignals.length, 2);
    const auditedActions = await readService.listActions({
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      limit: 10,
    }, { subject: 'verified-ops-reader' });
    assert.equal(auditedActions.length, 2);
    assert.equal(await readAudit.countDocuments({ actorId: 'ops-reader-1' }), 3);
    const readAuditRows = await readAudit.find({ actorId: 'ops-reader-1' }, {
      projection: { _id: 0, recordHash: 0 },
    }).toArray();
    assert.ok(readAuditRows.every(row => !('details' in row) && !('payload' in row) && !('exception' in row)));
    await assert.rejects(() => readService.listIncidents({
      scope: { global: true },
      limit: 10,
    }, { subject: 'verified-ops-reader' }), /GLOBAL_RELIABILITY_READ_FORBIDDEN/);
    assert.equal(await readAudit.countDocuments({ actorId: 'ops-reader-1' }), 3,
      'denied reads must not create successful-read audit records');

    const deniedControl = new ReliabilityIncidentControlService(
      mongoose.connection,
      store,
      {
        async authorizeAndResolveActor() {
          throw new Error('RELIABILITY_INCIDENT_ACTION_FORBIDDEN');
        },
      },
    );
    await assert.rejects(() => deniedControl.resolve({
      commandId: '44444444-4444-4444-8444-444444444444',
      incidentKey: first.incidentKey,
      scope: { tenantId: 'reliability-test-tenant' },
      principal: { subject: 'unprivileged-user' },
      reasonCode: 'UNAUTHORIZED_ATTEMPT',
      expectedRevision: 4,
    }), /RELIABILITY_INCIDENT_ACTION_FORBIDDEN/);
    const [stillResolved] = await store.listIncidents({
      scope: { tenantId: 'reliability-test-tenant' },
      minimumSeverity: 'CRITICAL',
      limit: 10,
    });
    assert.equal(stillResolved.status, 'RESOLVED', 'authorization failure must not mutate incident state');

    await assert.rejects(() => control.acknowledge({
      ...acknowledgeCommand,
      commandId: '44444444-4444-4444-8444-444444444443',
      expectedRevision: 4,
    }), /SHARED_RELIABILITY_INCIDENT_STATE_CONFLICT/);

    const reopened = makeSignal('WARNING', '33333333-3333-4333-8333-333333333333', { attempt: 3 }, new Date('2026-12-04T10:06:00.000Z'));
    await append(reopened);
    const [reopenedIncident] = await store.listIncidents({
      scope: { tenantId: 'reliability-test-tenant' },
      minimumSeverity: 'CRITICAL',
      limit: 10,
    });
    assert.equal(reopenedIncident.status, 'OPEN');
    assert.equal(reopenedIncident.revision, 5);
    assert.equal(reopenedIncident.acknowledgedAt, null);
    assert.equal(reopenedIncident.resolvedAt, null);
    assert.equal(await alerts.countDocuments({ incidentKey: first.incidentKey }), 2,
      'a new critical occurrence after resolution must create a fresh alert cycle');

    const boundedOutbox = new MongoReliabilityAlertOutbox(mongoose.connection, { leaseMs: 1_000, maxAttempts: 2 });
    const firstClaim = await boundedOutbox.claimNext('alert-worker-a');
    assert.ok(firstClaim);
    const retryOutcome = await boundedOutbox.markFailed(firstClaim, 'PROVIDER_UNAVAILABLE', new Date(Date.now() - 1_000));
    assert.equal(retryOutcome, 'RETRY');
    const secondClaim = await boundedOutbox.claimNext('alert-worker-b');
    assert.ok(secondClaim);
    assert.equal(secondClaim.attempts, 2);
    assert.equal(await boundedOutbox.markFailed(secondClaim, 'PROVIDER_UNAVAILABLE', new Date()), 'DEAD');
    assert.equal((await boundedOutbox.countByStatus()).DEAD, 1);


    assert.throws(() => createReliabilitySignal({
      category: 'SECURITY',
      severity: 'CRITICAL',
      source: 'SharedEvent.Consumer',
      errorCode: 'IDENTITY_CONFLICT',
      details: { requestPayload: 'must-not-be-recorded' },
    }), /Sensitive or unbounded diagnostic fields are forbidden/);

    await assert.rejects(() => append({
      ...first,
      details: { attempt: 999 },
    }), /SHARED_RELIABILITY_SIGNAL_IDENTITY_CONFLICT/);
  } finally {
    await signals.deleteMany({ tenantId: 'reliability-test-tenant' }).catch(() => undefined);
    await incidents.deleteMany({ tenantId: 'reliability-test-tenant' }).catch(() => undefined);
    await alerts.deleteMany({ tenantId: 'reliability-test-tenant' }).catch(() => undefined);
    await readAudit.deleteMany({ actorId: 'ops-reader-1' }).catch(() => undefined);
    await db.collection('shared_reliability_alert_capacity').updateOne(
      { _id: 'global' },
      { $set: { activeCount: await alerts.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } }) } },
    ).catch(() => undefined);
    await mongoose.disconnect();
  }
});
