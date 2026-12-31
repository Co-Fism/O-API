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
  expectCode(() => policy({ version: 'v'.repeat(129) }), 'POLICY_INVALID');
  expectCode(() => policy({ allowedConsumers: ['c'.repeat(129)] }), 'POLICY_INVALID');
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

test('domain service evaluates policy against normalized transaction identity', () => {
  const service = new OtpDomainService();
  const normalized = service.createTransaction(policy(), {
    ...issueInput,
    consumerId: ' auth ',
    purpose: ' AUTH_LOGIN ',
    flowId: ' flow-1 ',
    targetBinding: ' opaque-target-binding ',
  });
  assert.equal(normalized.consumerId, 'auth');
  assert.equal(normalized.purpose, 'AUTH_LOGIN');
  assert.equal(normalized.flowId, 'flow-1');
  assert.equal(normalized.targetBinding, 'opaque-target-binding');
});

test('transaction validates identity, timestamps and immutable input snapshot', () => {
  expectCode(() => transaction({ transactionId: '  ' }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ expiresAt: issueInput.createdAt }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ maxAttempts: 0 }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ resendNotBefore: 999 }), 'INVALID_ARGUMENT');
  expectCode(() => transaction({ createdAt: 1_000.5 }), 'INVALID_ARGUMENT');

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
  assert.equal(item.consume(4_000, metadata(4_000)), true);
  assert.equal(item.status, 'CONSUMED');
  assert.equal(item.consumedAt, 4_000);
  expectCode(() => item.consume(5_000, metadata(5_000)), 'TRANSACTION_NOT_CONSUMABLE');
});

test('expiry is enforced at delivery, verification and consumption boundaries', () => {
  const atDelivery = transaction();
  assert.equal(atDelivery.markDeliveryAccepted(issueInput.expiresAt, metadata(issueInput.expiresAt)), false);
  assert.equal(atDelivery.status, 'EXPIRED');
  assert.equal(atDelivery.uncommittedEvents[0]?.eventType, 'Otp.TransactionExpired');

  const atVerify = transaction();
  atVerify.markDeliveryAccepted(2_000, metadata(2_000));
  assert.equal(atVerify.recordVerification({ now: issueInput.expiresAt, codeMatches: true }, metadata(issueInput.expiresAt)), false);
  assert.equal(atVerify.status, 'EXPIRED');

  const atConsume = transaction();
  atConsume.markDeliveryAccepted(2_000, metadata(2_000));
  atConsume.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000));
  assert.equal(atConsume.consume(issueInput.expiresAt, metadata(issueInput.expiresAt)), false);
  assert.equal(atConsume.status, 'EXPIRED');
  assert.equal(atConsume.uncommittedEvents[2]?.eventType, 'Otp.TransactionExpired');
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

test('flow is immutable identity and verifies ownership without owning transaction state', () => {
  const instance = flow();
  assert.equal(instance.consumerId, 'auth');
  assert.equal(instance.purpose, 'AUTH_LOGIN');
  assert.equal(instance.flowId, 'flow-1');
  assert.equal(instance.targetBinding, 'opaque-target-binding');
  assert.equal(instance.createdAt, 1_000);
  assert.equal(instance instanceof OtpAggregateRoot, false);
  assert.equal(transaction() instanceof OtpAggregateRoot, true);
  assert.equal('register' in instance, false);
  expectCode(() => OtpFlow.create({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'flow-2',
    targetBinding: 'target-2', createdAt: 1_000.5,
  }), 'INVALID_ARGUMENT');
  expectCode(() => instance.assertOwns(transaction({ flowId: 'different-flow' })), 'BINDING_MISMATCH');
  expectCode(() => instance.assertOwns(transaction({ targetBinding: 'other-target' })), 'BINDING_MISMATCH');
});

test('flow admission checks consistent state while idempotency remains a repository invariant', () => {
  const service = new OtpDomainService();
  const instance = flow();
  const candidate = transaction();
  assert.doesNotThrow(() => service.assertFlowRegistration(instance, candidate, 1_000, policy(), {
    activeTransactionCount: 0, lastIssuedAt: null,
  }));
  expectCode(() => service.assertFlowRegistration(instance, candidate, 1_000, policy(), {
    activeTransactionCount: 1, lastIssuedAt: 1_000,
  }), 'FLOW_CONCURRENCY_LIMIT');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 30_999, policy(), {
    activeTransactionCount: 0, lastIssuedAt: 1_000,
  }), 'RESEND_COOLDOWN');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 31_000, policy(), {
    activeTransactionCount: -1, lastIssuedAt: 1_000,
  }), 'INVALID_ARGUMENT');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 31_000, policy(), {
    activeTransactionCount: 0, lastIssuedAt: 32_000,
  }), 'INVALID_ARGUMENT');
  expectCode(() => service.assertFlowRegistration(instance, candidate, issueInput.expiresAt, policy(), {
    activeTransactionCount: 0, lastIssuedAt: null,
  }), 'TRANSACTION_EXPIRED');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 31_000, policy({ enabled: false }), {
    activeTransactionCount: 0, lastIssuedAt: null,
  }), 'POLICY_DISABLED');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 31_000, policy({ maxAttempts: 4 }), {
    activeTransactionCount: 0, lastIssuedAt: null,
  }), 'POLICY_INVALID');
  expectCode(() => service.assertFlowRegistration(instance, candidate, 31_000, policy({ maxTtlSeconds: 60 }), {
    activeTransactionCount: 0, lastIssuedAt: null,
  }), 'POLICY_INVALID');
  assert.doesNotThrow(() => service.assertFlowRegistration(instance, candidate, 31_000, policy(), {
    activeTransactionCount: 0, lastIssuedAt: 1_000,
  }));
});

test('receipt creation requires a verified transaction and exact immutable bindings', () => {
  const service = new OtpDomainService();
  const item = transaction();
  const receiptData: OtpReceiptSnapshot = {
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'opaque-target-binding',
    correlationId: 'corr-1',
    assurance: 'high', assertionKind: 'PRIVILEGED_LOGIN',
    issuedAt: 3_000, expiresAt: 93_000, policyVersion: 'policy-v1',
  };
  expectCode(() => service.createReceipt(item, receiptData, policy(), metadata(3_000)), 'TRANSACTION_NOT_CONSUMABLE');
  item.markDeliveryAccepted(2_000, metadata(2_000));
  item.recordVerification({ now: 3_000, codeMatches: true }, metadata(3_000));
  const receipt = service.createReceipt(item, receiptData, policy(), metadata(3_000));
  assert.equal(receipt.status, 'ACTIVE');
  assert.equal(receipt instanceof OtpAggregateRoot, true);
  assert.equal(receipt.uncommittedEvents[0]?.eventType, 'Otp.VerificationReceiptIssued');
  assert.equal(receipt.aggregateVersion, 1);
  expectCode(() => service.createReceipt(item, receiptData, policy({ enabled: false }), metadata(3_000)), 'POLICY_DISABLED');
  expectCode(() => service.createReceipt(item, { ...receiptData, targetBinding: 'other' }, policy(), metadata(3_000)), 'BINDING_MISMATCH');
  expectCode(() => service.createReceipt(item, { ...receiptData, correlationId: 'other-correlation' }, policy(), metadata(3_000)), 'BINDING_MISMATCH');
  expectCode(() => service.createReceipt(item, { ...receiptData, expiresAt: 200_000 }, policy(), metadata(3_000)), 'POLICY_INVALID');
  expectCode(() => service.createReceipt(item, {
    ...receiptData, issuedAt: issueInput.expiresAt, expiresAt: issueInput.expiresAt + 30_000,
  }, policy(), metadata(issueInput.expiresAt)), 'TRANSACTION_EXPIRED');
});

test('receipt binding, expiry, revoke and one-time consume reject replay', () => {
  const data: OtpReceiptSnapshot = {
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    correlationId: 'correlation-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 91_000, policyVersion: 'policy-v1',
  };
  const binding = { consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1' };
  expectCode(() => OtpVerificationReceipt.issue(data, metadata(1_000, 'different-correlation')), 'BINDING_MISMATCH');
  const receipt = OtpVerificationReceipt.issue(data, metadata(1_000, 'correlation-1'));
  expectCode(() => receipt.assertBinding({ ...binding, consumerId: 'user' }, 2_000), 'BINDING_MISMATCH');
  assert.doesNotThrow(() => receipt.assertBinding(binding, 1_500));
  receipt.consume(binding, 2_000, metadata(2_000, 'correlation-1'));
  assert.equal(receipt.status, 'CONSUMED');
  expectCode(() => receipt.consume(binding, 3_000, metadata(3_000, 'correlation-1')), 'RECEIPT_ALREADY_CONSUMED');

  const revoked = OtpVerificationReceipt.issue({ ...data, receiptId: 'receipt-2' }, metadata(1_000, 'correlation-1'));
  revoked.revoke(2_000, metadata(2_000, 'correlation-1'));
  expectCode(() => revoked.assertBinding(binding, 3_000), 'RECEIPT_REVOKED');

  const expired = OtpVerificationReceipt.issue({ ...data, receiptId: 'receipt-3', expiresAt: 2_000 }, metadata(1_000, 'correlation-1'));
  expectCode(() => expired.assertBinding(binding, 2_000), 'RECEIPT_EXPIRED');
  assert.equal(expired.status, 'ACTIVE');
  assert.equal(expired.expire(2_000, metadata(2_000, 'correlation-1')), true);
  assert.equal(expired.status, 'EXPIRED');
  assert.deepEqual(expired.uncommittedEvents.map(event => event.eventType), [
    'Otp.VerificationReceiptIssued',
    'Otp.VerificationReceiptExpired',
  ]);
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
