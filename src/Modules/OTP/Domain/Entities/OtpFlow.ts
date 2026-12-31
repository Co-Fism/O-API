import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpEntity } from './OtpEntity.js';
import { OtpFlowId } from '../ValueObjects/OtpIdentifiers.js';
import { OtpTransaction } from './OtpTransaction.js';
import { OtpPolicy } from '../Policies/OtpPolicy.js';

export interface OtpFlowIdentity {
  readonly consumerId: string;
  readonly purpose: string;
  readonly flowId: string;
  readonly targetBinding: string;
  readonly createdAt: number;
}

export interface OtpFlowRegistrationState {
  /** Number of non-terminal transactions observed in the same flow snapshot. */
  readonly activeTransactionCount: number;
  /** Timestamp of the latest accepted issue operation, or null when none exists. */
  readonly lastIssuedAt: number | null;
}

function normalizeRequired(value: string, label: string, maxLength = 256): string {
  const normalized = value.trim();
  invariant(normalized.length > 0 && normalized.length <= maxLength, 'INVALID_ARGUMENT', `${label} is invalid.`);
  return normalized;
}

/**
 * Immutable flow identity and binding entity.
 *
 * A flow is deliberately NOT an aggregate: transactions are independent
 * aggregate roots with their own versions/events. Flow-wide admission is
 * evaluated against a repository-provided consistent state snapshot; durable
 * uniqueness and concurrency are enforced atomically by the repository/UoW.
 */
export class OtpFlow extends OtpEntity<OtpFlowId> {
  private constructor(private readonly flowIdentity: OtpFlowIdentity) {
    super(new OtpFlowId(flowIdentity.flowId));
  }

  public static create(identity: OtpFlowIdentity): OtpFlow {
    invariant(Number.isSafeInteger(identity.createdAt) && identity.createdAt >= 0, 'INVALID_ARGUMENT', 'Flow creation time is invalid.');
    const normalized = Object.freeze({
      consumerId: normalizeRequired(identity.consumerId, 'Flow consumer', 128),
      purpose: normalizeRequired(identity.purpose, 'Flow purpose', 128),
      flowId: normalizeRequired(identity.flowId, 'Flow ID', 128),
      targetBinding: normalizeRequired(identity.targetBinding, 'Flow target binding'),
      createdAt: identity.createdAt,
    });
    return new OtpFlow(normalized);
  }

  public assertOwns(transaction: OtpTransaction): void {
    invariant(transaction.consumerId === this.flowIdentity.consumerId
      && transaction.purpose === this.flowIdentity.purpose
      && transaction.flowId === this.flowIdentity.flowId
      && transaction.targetBinding === this.flowIdentity.targetBinding,
    'BINDING_MISMATCH', 'Transaction does not belong to this OTP flow.');
    invariant(transaction.createdAt >= this.flowIdentity.createdAt, 'INVALID_ARGUMENT', 'Transaction predates its OTP flow.');
  }

  public assertCanRegister(
    transaction: OtpTransaction,
    now: number,
    policy: OtpPolicy,
    state: OtpFlowRegistrationState,
  ): void {
    this.assertOwns(transaction);
    invariant(Number.isSafeInteger(now) && now >= this.flowIdentity.createdAt && now >= transaction.createdAt,
      'INVALID_ARGUMENT', 'Flow registration time is invalid.');
    invariant(now < transaction.expiresAt, 'TRANSACTION_EXPIRED', 'Expired transaction cannot be registered.');
    invariant(transaction.policyVersion === policy.version, 'POLICY_INVALID', 'Transaction policy version mismatch.');
    const ttlSeconds = (transaction.expiresAt - transaction.createdAt) / 1000;
    invariant(ttlSeconds >= policy.minTtlSeconds && ttlSeconds <= policy.maxTtlSeconds,
      'POLICY_INVALID', 'Transaction TTL is outside policy bounds.');
    invariant(transaction.maxAttempts === policy.maxAttempts,
      'POLICY_INVALID', 'Transaction attempt limit does not match policy.');
    invariant(transaction.resendNotBefore >= transaction.createdAt + policy.resendCooldownSeconds * 1000,
      'POLICY_INVALID', 'Transaction resend cooldown is shorter than policy.');
    policy.assertCanIssue({
      consumerId: transaction.consumerId,
      purpose: transaction.purpose,
      channel: transaction.channel,
      assurance: transaction.assurance,
      ...(transaction.assertionKind === undefined ? {} : { assertionKind: transaction.assertionKind }),
    });
    invariant(transaction.status === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Only a new pending transaction can be registered.');
    invariant(Number.isSafeInteger(state.activeTransactionCount) && state.activeTransactionCount >= 0,
      'INVALID_ARGUMENT', 'Flow active transaction count is invalid.');
    invariant(state.activeTransactionCount === 0 || state.lastIssuedAt !== null,
      'INVALID_ARGUMENT', 'Active flow transactions require a last issue timestamp.');
    invariant(state.activeTransactionCount < policy.maxConcurrentTransactionsPerFlow,
      'FLOW_CONCURRENCY_LIMIT', 'Maximum active OTP transactions for this flow reached.');
    if (state.lastIssuedAt !== null) {
      invariant(Number.isSafeInteger(state.lastIssuedAt)
        && state.lastIssuedAt >= this.flowIdentity.createdAt
        && state.lastIssuedAt <= now,
      'INVALID_ARGUMENT', 'Flow last issue timestamp is invalid.');
      invariant(now >= state.lastIssuedAt + policy.resendCooldownSeconds * 1000,
        'RESEND_COOLDOWN', 'OTP resend cooldown has not elapsed.');
    }
  }

  public get consumerId(): string { return this.flowIdentity.consumerId; }
  public get purpose(): string { return this.flowIdentity.purpose; }
  public get flowId(): string { return this.flowIdentity.flowId; }
  public get targetBinding(): string { return this.flowIdentity.targetBinding; }
  public get createdAt(): number { return this.flowIdentity.createdAt; }
}
