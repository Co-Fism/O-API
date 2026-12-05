import assert from 'node:assert/strict';
import test from 'node:test';
import { TransactionalEventAuditAppender } from '../src/Shared/EventAudit/Operations/TransactionalEventAuditAppender.ts';

const event = {
  eventId: '11111111-1111-4111-8111-111111111111',
  operationId: '22222222-2222-4222-8222-222222222222',
  correlationId: 'request-correlation',
  tenantId: 'tenant-1',
  module: 'SellerApplication',
  eventName: 'SellerApplication.Submitted',
  schemaVersion: 1,
  occurredAt: '2026-12-05T10:00:00.000Z',
  payload: { applicationId: 'app-1', revision: 2 },
};
const auditRecord = {
  auditId: '33333333-3333-4333-8333-333333333333',
  operationId: event.operationId,
  correlationId: event.correlationId,
  tenantId: event.tenantId,
  module: event.module,
  action: 'seller_application.submitted',
  evidenceType: 'COMMITTED',
  outcome: 'SUCCEEDED',
  occurredAt: event.occurredAt,
  details: { revision: 2 },
};
const retention = {
  policyId: 'seller-application',
  policyVersion: 1,
  mode: 'PERMANENT',
  ttlSeconds: null,
  expiresAt: null,
  legalHold: false,
  retentionScore: '100',
};

function fixture() {
  const calls = [];
  const session = { inTransaction: () => true };
  const registry = {
    parse: value => value,
    resolveRetentionPolicy: (...args) => {
      calls.push({ kind: 'retention', args });
      return retention;
    },
  };
  const outbox = {
    append: async (...args) => calls.push({ kind: 'outbox', args }),
  };
  const audit = {
    append: async (...args) => calls.push({ kind: 'audit', args }),
  };
  return { appender: new TransactionalEventAuditAppender(registry, outbox, audit), calls, session };
}

test('event and audit evidence use the same caller-owned transaction session', async () => {
  const { appender, calls, session } = fixture();
  const result = await appender.append(event, auditRecord, session);
  assert.deepEqual(result, {
    eventId: event.eventId,
    auditId: auditRecord.auditId,
    streamId: 'tenant/tenant-1/module/SellerApplication',
  });
  assert.deepEqual(calls.map(call => call.kind), ['retention', 'outbox', 'audit']);
  assert.equal(calls[1].args[2], session);
  assert.equal(calls[2].args[2], session);
  assert.equal(calls[1].args[0].eventId, event.eventId);
  assert.equal(calls[2].args[0].auditId, auditRecord.auditId);
});

test('event/audit tenant, operation, correlation and module identities must match before writes', async () => {
  for (const patch of [
    { tenantId: 'tenant-other' },
    { operationId: '44444444-4444-4444-8444-444444444444' },
    { correlationId: 'other-correlation' },
    { module: 'OtherModule' },
  ]) {
    const { appender, calls, session } = fixture();
    await assert.rejects(() => appender.append(event, { ...auditRecord, ...patch }, session),
      /SHARED_EVENT_AUDIT_CONTEXT_MISMATCH/);
    assert.deepEqual(calls, []);
  }
});

test('append boundary rejects calls outside the business transaction', async () => {
  const { appender, calls } = fixture();
  await assert.rejects(() => appender.append(event, auditRecord, { inTransaction: () => false }),
    /SHARED_EVENT_AUDIT_APPEND_REQUIRES_ACTIVE_TRANSACTION/);
  assert.deepEqual(calls, []);
});
