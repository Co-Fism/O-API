import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpPolicy } from '../Policies/OtpPolicy.js';
import { OtpTransaction } from '../Entities/OtpTransaction.js';
import { OtpVerificationReceipt } from '../Entities/OtpVerificationReceipt.js';
import { OtpFlow } from '../Entities/OtpFlow.js';
import type { OtpFlowRegistrationState } from '../Entities/OtpFlow.js';
import type { OtpEventMetadata, OtpIssueSnapshot, OtpReceiptSnapshot } from '../OtpDomainTypes.js';

/** Pure domain factory/orchestrator; no clock, randomness, crypto or storage. */
export class OtpDomainService {
  public createTransaction(policy: OtpPolicy, input: OtpIssueSnapshot): OtpTransaction {
    const transaction = OtpTransaction.issue(input);
    policy.assertCanIssue({
      consumerId: transaction.consumerId,
      purpose: transaction.purpose,
      channel: transaction.channel,
      assurance: transaction.assurance,
      ...(transaction.assertionKind === undefined ? {} : { assertionKind: transaction.assertionKind }),
    });
    const ttlSeconds = (transaction.expiresAt - transaction.createdAt) / 1000;
    invariant(ttlSeconds >= policy.minTtlSeconds && ttlSeconds <= policy.maxTtlSeconds, 'POLICY_INVALID', 'Requested TTL is outside policy bounds.');
    invariant(transaction.maxAttempts === policy.maxAttempts, 'POLICY_INVALID', 'Attempt limit must match the effective policy.');
    invariant(transaction.resendNotBefore >= transaction.createdAt + policy.resendCooldownSeconds * 1000, 'POLICY_INVALID', 'Resend cooldown is shorter than policy.');
    invariant(transaction.policyVersion === policy.version, 'POLICY_INVALID', 'Transaction policy version does not match the evaluated policy.');
    return transaction;
  }

  public assertFlowRegistration(
    flow: OtpFlow,
    transaction: OtpTransaction,
    now: number,
    policy: OtpPolicy,
    state: OtpFlowRegistrationState,
  ): void {
    flow.assertCanRegister(transaction, now, policy, state);
  }

  public createReceipt(
    transaction: OtpTransaction,
    receipt: OtpReceiptSnapshot,
    policy: OtpPolicy,
    metadata: OtpEventMetadata,
  ): OtpVerificationReceipt {
    invariant(transaction.status === 'VERIFIED', 'TRANSACTION_NOT_CONSUMABLE', 'Receipt requires a verified transaction.');
    const created = OtpVerificationReceipt.issue(receipt, metadata);
    policy.assertCanIssue({
      consumerId: transaction.consumerId,
      purpose: transaction.purpose,
      channel: transaction.channel,
      assurance: transaction.assurance,
      ...(transaction.assertionKind === undefined ? {} : { assertionKind: transaction.assertionKind }),
    });
    invariant(created.transactionId === transaction.id, 'BINDING_MISMATCH', 'Receipt transaction binding mismatch.');
    invariant(created.consumerId === transaction.consumerId, 'BINDING_MISMATCH', 'Receipt consumer binding mismatch.');
    invariant(created.purpose === transaction.purpose, 'BINDING_MISMATCH', 'Receipt purpose binding mismatch.');
    invariant(created.flowId === transaction.flowId, 'BINDING_MISMATCH', 'Receipt flow binding mismatch.');
    invariant(created.targetBinding === transaction.targetBinding, 'BINDING_MISMATCH', 'Receipt target binding mismatch.');
    invariant(created.correlationId === transaction.correlationId, 'BINDING_MISMATCH', 'Receipt correlation binding mismatch.');
    invariant(created.assurance === transaction.assurance, 'BINDING_MISMATCH', 'Receipt assurance mismatch.');
    invariant(created.assertionKind === transaction.assertionKind, 'BINDING_MISMATCH', 'Receipt assertion kind mismatch.');
    invariant(created.issuedAt >= (transaction.verifiedAt ?? Number.POSITIVE_INFINITY), 'INVALID_ARGUMENT', 'Receipt cannot predate verification.');
    invariant(created.issuedAt < transaction.expiresAt, 'TRANSACTION_EXPIRED', 'Receipt cannot be issued after its source transaction expires.');
    invariant(created.expiresAt <= created.issuedAt + policy.receiptTtlSeconds * 1000, 'POLICY_INVALID', 'Receipt lifetime exceeds policy.');
    invariant(created.policyVersion === policy.version && created.policyVersion === transaction.policyVersion, 'POLICY_INVALID', 'Receipt policy version mismatch.');
    invariant(metadata.correlationId === transaction.correlationId, 'BINDING_MISMATCH', 'Receipt event correlation does not match its transaction.');
    return created;
  }
}
