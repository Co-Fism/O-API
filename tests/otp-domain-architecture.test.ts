import test from 'node:test';
import assert from 'node:assert/strict';
import { OtpAggregateRoot, OtpConsumerId, OtpDomainError, OtpFlowId, OtpTransaction, OtpVerificationReceipt } from '../src/Modules/OTP/Domain/index.js';
import { DomainEventSchemaRegistry } from '../src/Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { OtpEventAuditAdapter, registerOtpDomainEvents } from '../src/Modules/OTP/Infrastructure/EventAudit/OtpEventAuditAdapter.js';
import type { TransactionalEventAuditAppender } from '../src/Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';
import type { OtpEventMetadata } from '../src/Modules/OTP/Domain/index.js';

class TestAggregate extends OtpAggregateRoot<OtpConsumerId> {
  public constructor() { super(new OtpConsumerId('aggregate-1')); }
  public record(metadata: OtpEventMetadata): void {
    this.recordEvent('Otp.TestRecorded', metadata.occurredAt, metadata, { status: 'RECORDED' });
  }
}

const metadata: OtpEventMetadata = {
  eventId: '00000000-0000-4000-8000-000000000001',
  operationId: '00000000-0000-4000-8000-000000000002',
  correlationId: 'correlation-1',
  occurredAt: 100,
};

test('typed value objects normalize and compare by type and value', () => {
  const left = new OtpConsumerId(' auth ');
  const same = new OtpConsumerId('auth');
  const differentType = new OtpFlowId('auth');
  assert.equal(left.toString(), 'auth');
  assert.equal(left.equals(same), true);
  assert.equal(left.equals(differentType), false);
  assert.throws(() => new OtpConsumerId('  '), OtpDomainError);
});

test('aggregate event buffer is immutable, ordered and retained until commit', () => {
  const aggregate = new TestAggregate();
  aggregate.record(metadata);
  const [event] = aggregate.uncommittedEvents;
  assert.ok(event);
  assert.equal(event.eventType, 'Otp.TestRecorded');
  assert.equal(event.sequence, 1);
  assert.equal(Object.isFrozen(event), true);
  assert.equal(Object.isFrozen(event.payload), true);
  assert.throws(() => aggregate.record(metadata), OtpDomainError);
  assert.throws(() => aggregate.markCommitted(0), OtpDomainError);
  assert.equal(aggregate.uncommittedEvents.length, 1);
  aggregate.markCommitted(1);
  assert.equal(aggregate.aggregateVersion, 1);
  assert.equal(aggregate.uncommittedEvents.length, 0);
});

test('OTP domain events map to the central EventAudit envelope and transactional appender', async () => {
  const transaction = OtpTransaction.issue({
    transactionId: 'tx-central-1', consumerId: 'auth', purpose: 'AUTH_LOGIN',
    channel: 'sms', targetBinding: 'opaque-target', flowId: 'flow-central-1',
    correlationId: 'corr-central-1', idempotencyKey: 'idempotency-central-1',
    codeDigest: 'opaque-digest', createdAt: 1_000, expiresAt: 121_000,
    maxAttempts: 3, resendNotBefore: 31_000, assurance: 'high',
    policyVersion: 'policy-v1',
  });
  transaction.markDeliveryAccepted(2_000, {
    eventId: '00000000-0000-4000-8000-000000000011',
    operationId: '00000000-0000-4000-8000-000000000012',
    correlationId: 'corr-central-1',
    occurredAt: 2_000,
  });

  const receipt = OtpVerificationReceipt.issue({
    receiptId: 'receipt-central-1',
    transactionId: transaction.id,
    consumerId: transaction.consumerId,
    purpose: transaction.purpose,
    flowId: transaction.flowId,
    targetBinding: transaction.targetBinding,
    correlationId: 'corr-central-1',
    assurance: transaction.assurance,
    issuedAt: 2_000,
    expiresAt: 92_000,
    policyVersion: transaction.policyVersion,
  }, {
    eventId: '00000000-0000-4000-8000-000000000021',
    operationId: '00000000-0000-4000-8000-000000000022',
    correlationId: 'corr-central-1',
    occurredAt: 2_000,
  });
  receipt.consume({
    consumerId: transaction.consumerId,
    purpose: transaction.purpose,
    flowId: transaction.flowId,
    targetBinding: transaction.targetBinding,
  }, 3_000, {
    eventId: '00000000-0000-4000-8000-000000000023',
    operationId: '00000000-0000-4000-8000-000000000024',
    correlationId: 'corr-central-1',
    occurredAt: 3_000,
  });

  const registry = new DomainEventSchemaRegistry();
  registerOtpDomainEvents(registry, {
    policyId: 'otp-events', policyVersion: 1, mode: 'PERMANENT',
    retentionScore: '100', legalHold: false,
  });
  const persisted: unknown[] = [];
  const appender = {
    async append(envelope: unknown, audit: unknown, session: unknown) {
      persisted.push({ envelope, audit, session });
      return { eventId: 'event', auditId: 'audit', streamId: 'stream' };
    },
  } as unknown as TransactionalEventAuditAppender;
  const adapter = new OtpEventAuditAdapter(appender);
  const session = { inTransaction: () => true };
  await adapter.append([...transaction.uncommittedEvents, ...receipt.uncommittedEvents], session as never);

  assert.equal(persisted.length, 3);
  const item = persisted[0] as { envelope: { module: string; eventName: string; payload: { transactionId: string } }; audit: { module: string; evidenceType: string } };
  assert.equal(item.envelope.module, 'OTP');
  assert.equal(item.envelope.eventName, 'Otp.TransactionIssued');
  assert.equal(item.envelope.payload.transactionId, transaction.id);
  assert.equal(item.audit.module, 'OTP');
  assert.equal(item.audit.evidenceType, 'COMMITTED');
  const receiptIssued = persisted[1] as { envelope: { eventName: string; payload: { status: string } } };
  const receiptConsumed = persisted[2] as { envelope: { eventName: string; payload: { status: string } } };
  assert.equal(receiptIssued.envelope.eventName, 'Otp.VerificationReceiptIssued');
  assert.equal(receiptIssued.envelope.payload.status, 'ACTIVE');
  assert.equal(receiptConsumed.envelope.eventName, 'Otp.VerificationReceiptConsumed');
  assert.equal(receiptConsumed.envelope.payload.status, 'CONSUMED');
});
