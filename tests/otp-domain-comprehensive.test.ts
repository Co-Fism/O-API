import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OtpAggregateRoot,
  OtpConsumerId,
  OtpDomainError,
  OtpDomainService,
  OtpFlow,
  OtpPolicy,
  OtpTransaction,
  OtpVerificationReceipt,
} from '../src/Modules/OTP/Domain/index.js';
import type {
  OtpEventMetadata,
  OtpIssueSnapshot,
  OtpPolicySnapshot,
  OtpReceiptSnapshot,
} from '../src/Modules/OTP/Domain/index.js';

const policyInput: OtpPolicySnapshot = {
  version: ' policy-v1 ',
  enabled: true,
  allowedConsumers: ['auth', 'user'],
  allowedPurposes: ['AUTH_LOGIN', 'USER_EMAIL_VERIFY'],
  allowedChannels: ['email', 'sms'],
  allowedAssertionKinds: ['PRIVILEGED_LOGIN'],
  maxTtlSeconds: 600,
  minTtlSeconds: 30,
  maxAttempts: 3,
  resendCooldownSeconds: 30,
  receiptTtlSeconds: 90,
  maxConcurrentTransactionsPerFlow: 1,
  allowedAssurance: ['standard', 'elevated', 'high'],
};

const issueInput: OtpIssueSnapshot = {
  transactionId: 'tx-1',
  consumerId: 'auth',
  purpose: 'AUTH_LOGIN',
  channel: 'sms',
  targetBinding: 'opaque-target-binding',
  flowId: 'flow-1',
  correlationId: 'corr-1',
  idempotencyKey: 'issue-key-1',
  codeDigest: 'opaque-code-digest',
  createdAt: 1_000,
  expiresAt: 121_000,
  maxAttempts: 3,
  resendNotBefore: 31_000,
  assurance: 'high',
  assertionKind: 'PRIVILEGED_LOGIN',
  policyVersion: 'policy-v1',
};

let eventSequence = 0;
function metadata(now: number, correlationId = 'corr-1'): OtpEventMetadata {
  eventSequence += 1;
  const suffix = String(eventSequence).padStart(12, '0');
  return {
    eventId: `00000000-0000-4000-8000-${suffix}`,
    operationId: '00000000-0000-4000-8000-999999999999',
    correlationId,
    occurredAt: now,
  };
}

function policy(overrides: Partial<OtpPolicySnapshot> = {}): OtpPolicy {
  return OtpPolicy.create({ ...policyInput, ...overrides });
}

function transaction(overrides: Partial<OtpIssueSnapshot> = {}): OtpTransaction {
  return OtpTransaction.issue({ ...issueInput, ...overrides });
}

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => error instanceof OtpDomainError && error.code === code);
}

function flow() {
  return OtpFlow.create({
    consumerId: ' auth ',
    purpose: ' AUTH_LOGIN ',
    flowId: ' flow-1 ',
    targetBinding: ' opaque-target-binding ',
    createdAt: 1_000,
  });
}

test('policy normalizes immutable catalog snapshots and rejects malformed catalogs', () => {
  const consumers = [' auth '];
  const created = policy({ allowedConsumers: consumers });
  consumers.push('user');
  assert.throws(() => created.assertCanIssue({
    consumerId: 'user', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), OtpDomainError);
  assert.equal(created.version, 'policy-v1');
  expectCode(() => policy({ allowedConsumers: [] }), 'POLICY_INVALID');
  expectCode(() => policy({ allowedConsumers: ['auth', ' auth '] }), 'POLICY_INVALID');
  expectCode(() => policy({ allowedPurposes: ['   '] }), 'POLICY_INVALID');
  expectCode(() => policy({ allowedAssertionKinds: ['ROOT', ' ROOT '] }), 'POLICY_INVALID');
  assert.doesNotThrow(() => policy({ allowedAssertionKinds: [] }));
  expectCode(() => policy({ minTtlSeconds: 601 }), 'POLICY_INVALID');
  expectCode(() => policy({ maxAttempts: 0 }), 'POLICY_INVALID');
  expectCode(() => policy({ maxConcurrentTransactionsPerFlow: -1 }), 'POLICY_INVALID');
});

test('policy is the sole domain gate for consumer, purpose, channel, assurance and assertion', () => {
  expectCode(() => policy({ enabled: false }).assertCanIssue({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), 'POLICY_DISABLED');
  expectCode(() => policy().assertCanIssue({
    consumerId: 'unknown', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), 'CONSUMER_NOT_ALLOWED');
  expectCode(() => policy().assertCanIssue({
    consumerId: 'auth', purpose: 'UNREGISTERED', channel: 'sms', assurance: 'high',
  }), 'PURPOSE_NOT_ALLOWED');
  expectCode(() => policy().assertCanIssue({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', channel: 'email', assurance: 'high', assertionKind: 'ROOT',
  }), 'ASSERTION_NOT_ALLOWED');
  expectCode(() => policy().assertCanIssue({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'unknown' as never,
  }), 'ASSURANCE_NOT_ALLOWED');
});

test('domain service enforces policy TTL, attempt, cooldown and version limits', () => {
  const service = new OtpDomainService();
  expectCode(() => service.createTransaction(policy(), { ...issueInput, expiresAt: 20_000 }), 'POLICY_INVALID');
  expectCode(() => service.createTransaction(policy(), { ...issueInput, maxAttempts: 9 }), 'POLICY_INVALID');
  expectCode(() => service.createTransaction(policy(), { ...issueInput, resendNotBefore: 1_001 }), 'POLICY_INVALID');
  expectCode(() => service.createTransaction(policy(), { ...issueInput, policyVersion: 'old' }), 'POLICY_INVALID');
  assert.equal(service.createTransaction(policy(), issueInput).status, 'PENDING_DELIVERY');
});

test('transaction validates identity, timestamps and immutable input snapshot', () => {
  expectCode(() => transaction({ transactionId: '  ' }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ expiresAt: issueInput.createdAt }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ maxAttempts: 0 }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ resendNotBefore: 999 }), 'INVALID_ARGUMENT');

  const source = { ...issueInput };
  const issued = OtpTransaction.issue(source);
  source.transactionId = 'mutated';
  assert.equal(issued.id, 'tx-1');
  assert.equal(Object.isFrozen(issued), false);
  assert.equal(issued.codeDigest, 'opaque-code-digest');
});

test('delivery must be accepted before verification and failed delivery is terminal', () => {
  const pending = transaction();
  expectCode(() => pending.recordVerification({ now: 2_000, codeMatches: true }, metadata(2_000)), 'TRANSACTION_NOT_VERIFIABLE');
  pending.markDeliveryFailed(2_000, metadata(2_000));
  assert.equal(pending.status, 'DELIVERY_FAILED');
  expectCode(() => pending.recordVerification({ now: 2_001, codeMatches: true }, metadata(2_001)), 'TRANSACTION_NOT_VERIFIABLE');
});

test('invalid verification attempts lock at the exact policy boundary', () => {
  const item = transaction();
  item.markDeliveryAccepted(2_000, metadata(2_000));
  assert.equal(item.recordVerification({ now: 3_000, codeMatches: false }, metadata(3_000)), false);
  assert.equal(item.attempts, 1);
  assert.equal(item.recordVerification({ now: 4_000, codeMatches: false }, metadata(4_000)), false);
  assert.equal(item.recordVerification({ now: 5_000, codeMatches: false }, metadata(5_000)), false);
  assert.equal(item.status, 'LOCKED');
  assert.equal(item.attempts, 3);
  expectCode(() => item.recordVerification({ now: 6_000, codeMatches: true }, metadata(6_000)), 'TRANSACTION_NOT_VERIFIABLE');
});

test('successful verification and consumption are separate one-way transitions', () => {
  const item = transaction();
  item.markDeliveryAccepted(2_000, metadata(2_000));
  assert.equal(item.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000)), true);
  assert.equal(item.status, 'VERIFIED');
  assert.equal(item.verifiedAt, 3_000);
  item.consume(4_000, metadata(4_000));
  assert.equal(item.status, 'CONSUMED');
  assert.equal(item.consumedAt, 4_000);
  expectCode(() => item.consume(5_000, metadata(5_000)), 'TRANSACTION_NOT_CONSUMABLE');
});

test('expiry is enforced at delivery, verification and consumption boundaries', () => {
  const atDelivery = transaction();
  expectCode(() => atDelivery.markDeliveryAccepted(issueInput.expiresAt, metadata(issueInput.expiresAt)), 'TRANSACTION_EXPIRED');
  assert.equal(atDelivery.status, 'EXPIRED');

  const atVerify = transaction();
  atVerify.markDeliveryAccepted(2_000, metadata(2_000));
  assert.equal(atVerify.recordVerification({ now: issueInput.expiresAt, codeMatches: true }, metadata(issueInput.expiresAt)), false);
  assert.equal(atVerify.status, 'EXPIRED');

  const atConsume = transaction();
  atConsume.markDeliveryAccepted(2_000, metadata(2_000));
  atConsume.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000));
  expectCode(() => atConsume.consume(issueInput.expiresAt, metadata(issueInput.expiresAt)), 'TRANSACTION_EXPIRED');
  assert.equal(atConsume.status, 'EXPIRED');
});

test('transaction rejects time reversal and correlation mismatch without invalid transition', () => {
  const item = transaction();
  item.markDeliveryAccepted(2_000, metadata(2_000));
  expectCode(() => item.recordVerification({ now: 1_999, codeMatches: true }, metadata(1_999)), 'TIME_NOT_MONOTONIC');
  expectCode(() => item.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000, 'wrong-correlation')), 'BINDING_MISMATCH');
  assert.equal(item.status, 'ISSUED');
});

test('domain events are immutable and exclude OTP secrets and target binding', () => {
  const item = transaction();
  item.markDeliveryAccepted(2_000, metadata(2_000));
  const [event] = item.uncommittedEvents;
  assert.ok(event);
  assert.equal(event.eventType, 'Otp.TransactionIssued');
  assert.equal(Object.isFrozen(event), true);
  assert.equal(Object.isFrozen(event.payload), true);
  assert.equal('codeDigest' in event.payload, false);
  assert.equal('targetBinding' in event.payload, false);
  assert.equal('otp' in event.payload, false);
});

test('flow normalizes its identity and enforces binding and event correlation', () => {
  const instance = flow();
  assert.equal(instance.consumerId, 'auth');
  assert.equal(instance.purpose, 'AUTH_LOGIN');
  expectCode(() => instance.register(transaction({ flowId: 'different-flow' }), 1_000, policy(), metadata(1_000)), 'BINDING_MISMATCH');
  expectCode(() => instance.register(transaction(), 1_000, policy(), metadata(1_000, 'other-correlation')), 'BINDING_MISMATCH');
});

test('flow idempotency returns the original only for an identical issue request', () => {
  const instance = flow();
  const original = transaction();
  assert.equal(instance.register(original, 1_000, policy(), metadata(1_000)), original);
  assert.equal(instance.register(transaction(), 1_000, policy(), metadata(1_000)), original);
  expectCode(() => instance.register(transaction({ codeDigest: 'different-digest' }), 1_000, policy(), metadata(1_000)), 'IDEMPOTENCY_CONFLICT');
  expectCode(() => instance.register(transaction({ expiresAt: 120_000 }), 1_000, policy(), metadata(1_000)), 'IDEMPOTENCY_CONFLICT');
  assert.equal(instance.activeTransactionCount, 1);
});

test('flow enforces active concurrency and resend cooldown', () => {
  const instance = flow();
  const first = transaction();
  instance.register(first, 1_000, policy(), metadata(1_000));
  expectCode(() => instance.register(transaction({
    transactionId: 'tx-2', idempotencyKey: 'issue-key-2',
    createdAt: 2_000, expiresAt: 122_000, resendNotBefore: 32_000,
  }), 31_000, policy(), metadata(31_000)), 'FLOW_CONCURRENCY_LIMIT');
  first.cancel(30_999, metadata(30_999));
  expectCode(() => instance.register(transaction({
    transactionId: 'tx-2', idempotencyKey: 'issue-key-2',
    createdAt: 30_999, expiresAt: 150_999, resendNotBefore: 60_999,
  }), 30_999, policy(), metadata(30_999)), 'RESEND_COOLDOWN');
  const next = transaction({
    transactionId: 'tx-2', idempotencyKey: 'issue-key-2',
    createdAt: 31_000, expiresAt: 151_000, resendNotBefore: 61_000,
  });
  assert.equal(instance.register(next, 31_000, policy(), metadata(31_000)), next);
});

test('receipt creation requires a verified transaction and exact immutable bindings', () => {
  const service = new OtpDomainService();
  const item = transaction();
  const receiptData: OtpReceiptSnapshot = {
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'opaque-target-binding',
    assurance: 'high', assertionKind: 'PRIVILEGED_LOGIN',
    issuedAt: 3_000, expiresAt: 93_000, policyVersion: 'policy-v1',
  };
  expectCode(() => service.createReceipt(item, receiptData, policy()), 'TRANSACTION_NOT_CONSUMABLE');
  item.markDeliveryAccepted(2_000, metadata(2_000));
  item.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000));
  assert.equal(service.createReceipt(item, receiptData, policy()).status, 'ACTIVE');
  expectCode(() => service.createReceipt(item, { ...receiptData, targetBinding: 'other' }, policy()), 'BINDING_MISMATCH');
  expectCode(() => service.createReceipt(item, { ...receiptData, expiresAt: 200_000 }, policy()), 'POLICY_INVALID');
});

test('receipt binding, expiry, revoke and one-time consume reject replay', () => {
  const data: OtpReceiptSnapshot = {
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 91_000, policyVersion: 'policy-v1',
  };
  const binding = { consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1' };
  const receipt = OtpVerificationReceipt.issue(data);
  expectCode(() => receipt.assertBinding({ ...binding, consumerId: 'user' }, 2_000), 'BINDING_MISMATCH');
  assert.doesNotThrow(() => receipt.assertBinding(binding, 1_500));
  receipt.consume(binding, 2_000);
  expectCode(() => receipt.consume(binding, 3_000), 'RECEIPT_ALREADY_CONSUMED');

  const revoked = OtpVerificationReceipt.issue({ ...data, receiptId: 'receipt-2' });
  revoked.revoke(2_000);
  expectCode(() => revoked.assertBinding(binding, 3_000), 'RECEIPT_REVOKED');

  const expired = OtpVerificationReceipt.issue({ ...data, receiptId: 'receipt-3', expiresAt: 2_000 });
  expectCode(() => expired.assertBinding(binding, 2_000), 'RECEIPT_EXPIRED');
  assert.equal(expired.status, 'EXPIRED');
});

test('aggregate event buffer advances versions and clears only after explicit commit', () => {
  class Aggregate extends OtpAggregateRoot<OtpConsumerId> {
    public constructor() { super(new OtpConsumerId('aggregate-1')); }
    public record(meta: OtpEventMetadata): void {
      this.recordEvent('Otp.DomainProbe', meta.occurredAt, meta, { status: 'OK' });
    }
  }
  const aggregate = new Aggregate();
  const eventMeta = metadata(10);
  aggregate.record(eventMeta);
  expectCode(() => aggregate.record(eventMeta), 'EVENT_ID_CONFLICT');
  assert.equal(aggregate.aggregateVersion, 1);
  assert.equal(aggregate.uncommittedEvents.length, 1);
  expectCode(() => aggregate.markCommitted(0), 'CONCURRENCY_CONFLICT');
  assert.equal(aggregate.uncommittedEvents.length, 1);
  aggregate.markCommitted(1);
  assert.equal(aggregate.aggregateVersion, 1);
  assert.equal(aggregate.uncommittedEvents.length, 0);
});
