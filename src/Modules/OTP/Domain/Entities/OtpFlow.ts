import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpAggregateRoot } from './OtpEntity.js';
import { OtpFlowId } from '../ValueObjects/OtpIdentifiers.js';
import type { OtpEventMetadata } from '../OtpDomainTypes.js';
import { OtpPolicy } from '../Policies/OtpPolicy.js';
import { OtpTransaction } from './OtpTransaction.js';

export interface OtpFlowIdentity {
  readonly consumerId: string;
  readonly purpose: string;
  readonly flowId: string;
  readonly targetBinding: string;
  readonly createdAt: number;
}

const ACTIVE_STATUSES = new Set(['PENDING_DELIVERY', 'ISSUED', 'VERIFIED']);

/**
 * Aggregate for one consumer-owned OTP flow. Enforces binding, idempotency,
 * resend cooldown and active transaction limits. Durable adapters must commit
 * updates atomically across processes.
 */
export class OtpFlow extends OtpAggregateRoot<OtpFlowId> {
  private readonly transactions = new Map<string, OtpTransaction>();
  private readonly idempotencyIndex = new Map<string, string>();
  private lastIssuedAtValue: number | null = null;

  private constructor(private readonly flowIdentity: OtpFlowIdentity) {
    super(new OtpFlowId(flowIdentity.flowId));
  }

  public static create(identity: OtpFlowIdentity): OtpFlow {
    invariant(identity.consumerId.trim().length > 0, 'INVALID_ARGUMENT', 'Flow consumer is required.');
    invariant(identity.purpose.trim().length > 0, 'INVALID_ARGUMENT', 'Flow purpose is required.');
    invariant(identity.flowId.trim().length > 0, 'INVALID_ARGUMENT', 'Flow ID is required.');
    invariant(identity.targetBinding.trim().length > 0, 'INVALID_ARGUMENT', 'Flow target binding is required.');
    invariant(Number.isFinite(identity.createdAt), 'INVALID_ARGUMENT', 'Flow creation time is invalid.');
    return new OtpFlow(Object.freeze({ ...identity }));
  }

  public register(transaction: OtpTransaction, now: number, policy: OtpPolicy, metadata: OtpEventMetadata): OtpTransaction {
    invariant(Number.isFinite(now) && now >= this.flowIdentity.createdAt, 'INVALID_ARGUMENT', 'Flow operation time is invalid.');
    invariant(transaction.createdAt >= this.flowIdentity.createdAt && transaction.createdAt <= now, 'INVALID_ARGUMENT', 'Transaction creation must fall within this flow lifetime.');
    invariant(transaction.consumerId === this.flowIdentity.consumerId
      && transaction.purpose === this.flowIdentity.purpose
      && transaction.flowId === this.flowIdentity.flowId
      && transaction.targetBinding === this.flowIdentity.targetBinding,
    'BINDING_MISMATCH', 'Transaction does not belong to this OTP flow.');

    const existingId = this.idempotencyIndex.get(transaction.idempotencyKey);
    if (existingId !== undefined) {
      const existing = this.transactions.get(existingId);
      invariant(existing !== undefined, 'IDEMPOTENCY_CONFLICT', 'Idempotency index is inconsistent.');
      invariant(existing.id === transaction.id, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was reused for a different transaction.');
      return existing;
    }

    invariant(transaction.policyVersion === policy.version, 'POLICY_INVALID', 'Transaction policy version mismatch.');
    invariant(transaction.status === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Only a new pending transaction can be registered.');

    const activeCount = [...this.transactions.values()].filter(item => ACTIVE_STATUSES.has(item.status)).length;
    invariant(activeCount < policy.maxConcurrentTransactionsPerFlow, 'FLOW_CONCURRENCY_LIMIT', 'Maximum active OTP transactions for this flow reached.');
    if (this.lastIssuedAtValue !== null) {
      invariant(now >= this.lastIssuedAtValue + policy.resendCooldownSeconds * 1000, 'RESEND_COOLDOWN', 'OTP resend cooldown has not elapsed.');
    }

    invariant(metadata.correlationId === transaction.correlationId, 'BINDING_MISMATCH', 'Event correlation does not match transaction.');
    this.assertCanRecordEvent(metadata, now);
    this.transactions.set(transaction.id, transaction);
    this.idempotencyIndex.set(transaction.idempotencyKey, transaction.id);
    this.lastIssuedAtValue = now;
    this.recordEvent('Otp.FlowTransactionRegistered', now, metadata, {
      transactionId: transaction.id,
      consumerId: transaction.consumerId,
      purpose: transaction.purpose,
      flowId: transaction.flowId,
      status: transaction.status,
      policyVersion: transaction.policyVersion,
      attempts: transaction.attempts,
    });
    return transaction;
  }

  public getTransactionByIdempotencyKey(key: string): OtpTransaction | undefined {
    const id = this.idempotencyIndex.get(key);
    return id === undefined ? undefined : this.transactions.get(id);
  }

  public get activeTransactionCount(): number {
    return [...this.transactions.values()].filter(item => ACTIVE_STATUSES.has(item.status)).length;
  }

  public get lastIssuedAt(): number | null { return this.lastIssuedAtValue; }
  public get consumerId(): string { return this.flowIdentity.consumerId; }
  public get purpose(): string { return this.flowIdentity.purpose; }
  public get flowId(): string { return this.flowIdentity.flowId; }
  public get targetBinding(): string { return this.flowIdentity.targetBinding; }
}
