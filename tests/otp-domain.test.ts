import assert from 'node:assert/strict';
import test from 'node:test';
import { OtpDomainError, OtpDomainService, OtpFlow, OtpPolicy, OtpTransaction, OtpVerificationReceipt } from '../src/Modules/OTP/Domain/index.js';
import type { OtpIssueSnapshot, OtpPolicySnapshot, OtpReceiptSnapshot } from '../src/Modules/OTP/Domain/index.js';

const policySnapshot: OtpPolicySnapshot = {
  version: 'policy-v1',
  enabled: true,
  allowedConsumers: ['auth', 'user', 'seller-application'],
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

const issueSnapshot: OtpIssueSnapshot = {
  transactionId: 'otp-transaction-1',
  consumerId: 'auth',
  purpose: 'AUTH_LOGIN',
  channel: 'sms',
  targetBinding: 'target-hmac-v1',
  flowId: 'login-flow-1',
  correlationId: 'correlation-1',
  idempotencyKey: 'issue-key-1',
  codeDigest: 'otp-digest-v1',
  createdAt: 1_000,
  expiresAt: 121_000,
  maxAttempts: 3,
  resendNotBefore: 31_000,
  assurance: 'high',
  assertionKind: 'PRIVILEGED_LOGIN',
  policyVersion: 'policy-v1',
};

function makePolicy(overrides: Partial<OtpPolicySnapshot> = {}): OtpPolicy {
  return OtpPolicy.create({ ...policySnapshot, ...overrides });
}
function makeTransaction(overrides: Partial<OtpIssueSnapshot> = {}): OtpTransaction {
  return OtpTransaction.issue({ ...issueSnapshot, ...overrides });
}
let eventCounter = 0;
function eventMeta(now: number) {
  eventCounter += 1;
  return { eventId: `00000000-0000-4000-8000-${String(eventCounter).padStart(12, '0')}`, operationId: '00000000-0000-4000-8000-999999999999', correlationId: 'correlation-1', occurredAt: now };
}
function expectDomainError(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => error instanceof OtpDomainError && error.code === code);
}

test('policy validates its own structural invariants', () => {
  expectDomainError(() => makePolicy({ minTtlSeconds: 700 }), 'POLICY_INVALID');
  expectDomainError(() => makePolicy({ maxAttempts: 0 }), 'POLICY_INVALID');
  expectDomainError(() => makePolicy({ allowedConsumers: [] }), 'POLICY_INVALID');
});

test('policy rejects disabled, unknown consumer, purpose, channel and assertion', () => {
  expectDomainError(() => makePolicy({ enabled: false }).assertCanIssue({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), 'POLICY_DISABLED');
  expectDomainError(() => makePolicy().assertCanIssue({
    consumerId: 'unknown', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), 'CONSUMER_NOT_ALLOWED');
  expectDomainError(() => makePolicy().assertCanIssue({
    consumerId: 'auth', purpose: 'UNREGISTERED', channel: 'sms', assurance: 'high',
  }), 'PURPOSE_NOT_ALLOWED');
  expectDomainError(() => makePolicy().assertCanIssue({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high', assertionKind: 'ROOT_ACCESS',
  }), 'ASSERTION_NOT_ALLOWED');
});

test('domain factory enforces effective policy TTL, attempts, cooldown and version', () => {
  const service = new OtpDomainService();
  expectDomainError(() => service.createTransaction(makePolicy(), { ...issueSnapshot, expiresAt: 20_000 }), 'POLICY_INVALID');
  expectDomainError(() => service.createTransaction(makePolicy(), { ...issueSnapshot, maxAttempts: 99 }), 'POLICY_INVALID');
  expectDomainError(() => service.createTransaction(makePolicy(), { ...issueSnapshot, resendNotBefore: 1_001 }), 'POLICY_INVALID');
  expectDomainError(() => service.createTransaction(makePolicy(), { ...issueSnapshot, policyVersion: 'stale' }), 'POLICY_INVALID');
});

test('delivery acceptance is required before verification', () => {
  const transaction = makeTransaction();
  expectDomainError(() => transaction.recordVerification({ now: 2_000, codeMatches: true }, eventMeta(2_000)), 'TRANSACTION_NOT_VERIFIABLE');
  transaction.markDeliveryAccepted(2_000, eventMeta(2_000));
  assert.equal(transaction.status, 'ISSUED');
});

test('delivery failure is terminal and never becomes a valid issued OTP', () => {
  const transaction = makeTransaction();
  transaction.markDeliveryFailed(2_000, eventMeta(2_000));
  assert.equal(transaction.status, 'DELIVERY_FAILED');
  expectDomainError(() => transaction.recordVerification({ now: 2_001, codeMatches: true }, eventMeta(2_001)), 'TRANSACTION_NOT_VERIFIABLE');
});

test('invalid attempts increment and lock exactly at the configured limit', () => {
  const transaction = makeTransaction();
  transaction.markDeliveryAccepted(2_000, eventMeta(2_000));
  assert.equal(transaction.recordVerification({ now: 3_000, codeMatches: false }, eventMeta(3_000)), false);
  assert.equal(transaction.attempts, 1);
  assert.equal(transaction.recordVerification({ now: 4_000, codeMatches: false }, eventMeta(4_000)), false);
  assert.equal(transaction.attempts, 2);
  assert.equal(transaction.recordVerification({ now: 5_000, codeMatches: false }, eventMeta(5_000)), false);
  assert.equal(transaction.attempts, 3);
  assert.equal(transaction.status, 'LOCKED');
  expectDomainError(() => transaction.recordVerification({ now: 6_000, codeMatches: true }, eventMeta(6_000)), 'TRANSACTION_NOT_VERIFIABLE');
});

test('successful verification is distinct from one-time consumption', () => {
  const transaction = makeTransaction();
  transaction.markDeliveryAccepted(2_000, eventMeta(2_000));
  assert.equal(transaction.recordVerification({ now: 3_000, codeMatches: true }, eventMeta(3_000)), true);
  assert.equal(transaction.status, 'VERIFIED');
  transaction.consume(4_000, eventMeta(4_000));
  assert.equal(transaction.status, 'CONSUMED');
  assert.equal(transaction.consumedAt, 4_000);
  expectDomainError(() => transaction.consume(5_000, eventMeta(5_000)), 'TRANSACTION_NOT_CONSUMABLE');
});

test('expiry is enforced at verification and consumption boundaries', () => {
  const expiredAtVerify = makeTransaction();
  expiredAtVerify.markDeliveryAccepted(2_000, eventMeta(2_000));
  assert.equal(expiredAtVerify.recordVerification({ now: issueSnapshot.expiresAt, codeMatches: true }, eventMeta(issueSnapshot.expiresAt)), false);
  assert.equal(expiredAtVerify.status, 'EXPIRED');

  const expiredAtConsume = makeTransaction();
  expiredAtConsume.markDeliveryAccepted(2_000, eventMeta(2_000));
  expiredAtConsume.recordVerification({ now: 3_000, codeMatches: true }, eventMeta(3_000));
  expectDomainError(() => expiredAtConsume.consume(issueSnapshot.expiresAt, eventMeta(issueSnapshot.expiresAt)), 'TRANSACTION_EXPIRED');
});

test('cancellation is allowed only before verification', () => {
  const transaction = makeTransaction();
  transaction.cancel(2_000, eventMeta(2_000));
  assert.equal(transaction.status, 'CANCELLED');
  expectDomainError(() => transaction.cancel(3_000, eventMeta(3_000)), 'TRANSACTION_NOT_CANCELLABLE');
});

test('domain rejects time moving backwards across transitions', () => {
  const transaction = makeTransaction();
  transaction.markDeliveryAccepted(5_000, eventMeta(5_000));
  expectDomainError(() => transaction.recordVerification({ now: 4_999, codeMatches: true }, eventMeta(4_999)), 'TIME_NOT_MONOTONIC');
});

test('receipt can only be created from a verified matching transaction', () => {
  const service = new OtpDomainService();
  const policy = makePolicy();
  const transaction = makeTransaction();
  const receipt: OtpReceiptSnapshot = {
    receiptId: 'receipt-1',
    transactionId: issueSnapshot.transactionId,
    consumerId: issueSnapshot.consumerId,
    purpose: issueSnapshot.purpose,
    flowId: issueSnapshot.flowId,
    targetBinding: issueSnapshot.targetBinding,
    assurance: issueSnapshot.assurance,
    ...(issueSnapshot.assertionKind === undefined ? {} : { assertionKind: issueSnapshot.assertionKind }),
    issuedAt: 3_000,
    expiresAt: 93_000,
    policyVersion: 'policy-v1',
  };
  expectDomainError(() => service.createReceipt(transaction, receipt, policy), 'TRANSACTION_NOT_CONSUMABLE');
  transaction.markDeliveryAccepted(2_000, eventMeta(2_000));
  transaction.recordVerification({ now: 3_000, codeMatches: true }, eventMeta(3_000));
  const created = service.createReceipt(transaction, receipt, policy);
  assert.equal(created.status, 'ACTIVE');
});

test('receipt enforces consumer, purpose, flow and target binding', () => {
  const receipt = OtpVerificationReceipt.issue({
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 91_000, policyVersion: 'policy-v1',
  });
  expectDomainError(() => receipt.assertBinding({
    consumerId: 'user', purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
  }, 2_000), 'BINDING_MISMATCH');
  expectDomainError(() => receipt.assertBinding({
    consumerId: 'auth', purpose: 'OTHER', flowId: 'flow-1', targetBinding: 'target-1',
  }, 2_000), 'BINDING_MISMATCH');
});

test('receipt consumption is one-time and replay is rejected', () => {
  const receipt = OtpVerificationReceipt.issue({
    receiptId: 'receipt-1', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 91_000, policyVersion: 'policy-v1',
  });
  const binding = { consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1' };
  receipt.consume(binding, 2_000);
  assert.equal(receipt.status, 'CONSUMED');
  expectDomainError(() => receipt.consume(binding, 3_000), 'RECEIPT_ALREADY_CONSUMED');
});

test('expired and revoked receipts cannot be consumed', () => {
  const expired = OtpVerificationReceipt.issue({
    receiptId: 'receipt-expired', transactionId: 'tx-1', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 2_000, policyVersion: 'policy-v1',
  });
  const binding = { consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1' };
  expectDomainError(() => expired.assertBinding(binding, 2_000), 'RECEIPT_EXPIRED');
  assert.equal(expired.status, 'EXPIRED');

  const revoked = OtpVerificationReceipt.issue({
    receiptId: 'receipt-revoked', transactionId: 'tx-2', consumerId: 'auth',
    purpose: 'AUTH_LOGIN', flowId: 'flow-1', targetBinding: 'target-1',
    assurance: 'high', issuedAt: 1_000, expiresAt: 9_000, policyVersion: 'policy-v1',
  });
  revoked.revoke(1_500);
  expectDomainError(() => revoked.assertBinding(binding, 2_000), 'RECEIPT_REVOKED');
});

test('domain snapshots and policy inputs do not expose mutable policy arrays', () => {
  const consumers = ['auth'];
  const policy = OtpPolicy.create({ ...policySnapshot, allowedConsumers: consumers });
  consumers.push('untrusted');
  expectDomainError(() => policy.assertCanIssue({
    consumerId: 'untrusted', purpose: 'AUTH_LOGIN', channel: 'sms', assurance: 'high',
  }), 'CONSUMER_NOT_ALLOWED');
});


test('flow enforces idempotency, resend cooldown and active transaction limits', () => {
  const policy = makePolicy();
  const flow = OtpFlow.create({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'login-flow-1',
    targetBinding: 'target-hmac-v1', createdAt: 1_000,
  });
  const first = makeTransaction();
  assert.equal(flow.register(first, 1_000, policy, eventMeta(1_000)), first);
  assert.equal(flow.register(first, 1_000, policy, eventMeta(1_000)), first);
  assert.equal(flow.activeTransactionCount, 1);

  expectDomainError(() => flow.register(makeTransaction({
    transactionId: 'otp-transaction-2',
    idempotencyKey: 'issue-key-2',
    createdAt: 2_000,
    expiresAt: 122_000,
    resendNotBefore: 32_000,
  }), 31_000, policy, eventMeta(31_000)), 'FLOW_CONCURRENCY_LIMIT');

  first.markDeliveryAccepted(1_000, eventMeta(1_000));
  assert.equal(flow.register(first, 1_000, policy, eventMeta(1_000)), first, 'idempotent retry must recover the original issued transaction');
  first.cancel(30_999, eventMeta(30_999));
  const second = makeTransaction({
    transactionId: 'otp-transaction-2',
    idempotencyKey: 'issue-key-2',
    createdAt: 30_999,
    expiresAt: 150_999,
    resendNotBefore: 60_999,
  });
  expectDomainError(() => flow.register(second, 30_999, policy, eventMeta(30_999)), 'RESEND_COOLDOWN');
  assert.equal(flow.register(second, 31_000, policy, eventMeta(31_000)), second);
  assert.equal(flow.activeTransactionCount, 1);
});

test('flow rejects idempotency-key reuse and cross-flow transaction binding', () => {
  const policy = makePolicy();
  const flow = OtpFlow.create({
    consumerId: 'auth', purpose: 'AUTH_LOGIN', flowId: 'login-flow-1',
    targetBinding: 'target-hmac-v1', createdAt: 1_000,
  });
  flow.register(makeTransaction(), 1_000, policy, eventMeta(1_000));
  expectDomainError(() => flow.register(makeTransaction({
    transactionId: 'different-transaction',
  }), 1_000, policy, eventMeta(1_000)), 'IDEMPOTENCY_CONFLICT');
  expectDomainError(() => flow.register(makeTransaction({
    transactionId: 'other-flow-transaction',
    idempotencyKey: 'other-key',
    flowId: 'another-flow',
  }), 1_000, policy, eventMeta(1_000)), 'BINDING_MISMATCH');
});


test('failed receipt binding checks do not mutate receipt observation state', () => {
  const receipt = OtpVerificationReceipt.issue({
    receiptId: 'receipt-binding-no-mutation',
    transactionId: 'tx-1',
    consumerId: 'auth',
    purpose: 'AUTH_LOGIN',
    flowId: 'flow-1',
    targetBinding: 'target-1',
    assurance: 'high',
    issuedAt: 1_000,
    expiresAt: 91_000,
    policyVersion: 'policy-v1',
  });

  expectDomainError(() => receipt.assertBinding({
    consumerId: 'user',
    purpose: 'AUTH_LOGIN',
    flowId: 'flow-1',
    targetBinding: 'target-1',
  }, 2_000), 'BINDING_MISMATCH');

  assert.doesNotThrow(() => receipt.assertBinding({
    consumerId: 'auth',
    purpose: 'AUTH_LOGIN',
    flowId: 'flow-1',
    targetBinding: 'target-1',
  }, 1_500));
});
