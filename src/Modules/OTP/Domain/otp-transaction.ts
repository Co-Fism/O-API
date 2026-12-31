import { invariant } from './otp-domain.error.js';
import { OtpAggregateRoot } from './Entities/otp-aggregate-root.js';
import { OtpTransactionId } from './ValueObjects/otp-identifiers.js';
import type { OtpIssueSnapshot, OtpTransactionStatus, OtpVerificationInput } from './otp-domain.types.js';

/** Entity for one OTP issuance lifecycle. All time is explicit. */
export class OtpTransaction extends OtpAggregateRoot<OtpTransactionId> {
  private statusValue: OtpTransactionStatus = 'PENDING_DELIVERY';
  private attemptsValue = 0;
  private verifiedAtValue: number | null = null;
  private consumedAtValue: number | null = null;
  private lastTransitionAtValue: number;

  private constructor(private readonly data: OtpIssueSnapshot) {
    super(new OtpTransactionId(data.transactionId));
    this.lastTransitionAtValue = data.createdAt;
  }

  public static issue(data: OtpIssueSnapshot): OtpTransaction {
    invariant(data.transactionId.trim().length > 0, 'INVALID_ARGUMENT', 'Transaction ID is required.');
    invariant(data.consumerId.trim().length > 0, 'INVALID_ARGUMENT', 'Consumer ID is required.');
    invariant(data.purpose.trim().length > 0, 'INVALID_ARGUMENT', 'Purpose is required.');
    invariant(data.targetBinding.trim().length > 0, 'INVALID_ARGUMENT', 'Target binding is required.');
    invariant(data.flowId.trim().length > 0, 'INVALID_ARGUMENT', 'Flow ID is required.');
    invariant(data.correlationId.trim().length > 0, 'INVALID_ARGUMENT', 'Correlation ID is required.');
    invariant(data.idempotencyKey.trim().length > 0, 'INVALID_ARGUMENT', 'Idempotency key is required.');
    invariant(data.codeDigest.trim().length > 0, 'INVALID_ARGUMENT', 'Code digest is required.');
    invariant(Number.isFinite(data.createdAt) && Number.isFinite(data.expiresAt), 'INVALID_ARGUMENT', 'Timestamps must be finite.');
    invariant(data.expiresAt > data.createdAt, 'INVALID_ARGUMENT', 'Expiry must be after creation.');
    invariant(Number.isInteger(data.maxAttempts) && data.maxAttempts > 0, 'INVALID_ARGUMENT', 'Attempt limit must be positive.');
    invariant(data.resendNotBefore >= data.createdAt, 'INVALID_ARGUMENT', 'Resend time cannot precede creation.');
    invariant(data.policyVersion.trim().length > 0, 'INVALID_ARGUMENT', 'Policy version is required.');
    return new OtpTransaction(Object.freeze({ ...data }));
  }

  public markDeliveryAccepted(now: number): void {
    invariant(this.statusValue === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Transaction is not awaiting delivery.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) {
      this.expire(now);
      invariant(false, 'TRANSACTION_EXPIRED', 'Transaction expired before delivery acceptance.');
    }
    this.statusValue = 'ISSUED';
    this.lastTransitionAtValue = now;
  }

  public markDeliveryFailed(now: number): void {
    invariant(this.statusValue === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Transaction is not awaiting delivery.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) {
      this.expire(now);
      return;
    }
    this.statusValue = 'DELIVERY_FAILED';
    this.lastTransitionAtValue = now;
  }

  public recordVerification(input: OtpVerificationInput): boolean {
    invariant(this.statusValue === 'ISSUED', 'TRANSACTION_NOT_VERIFIABLE', 'Transaction is not in an issued state.');
    this.assertTime(input.now);
    if (input.now >= this.data.expiresAt) {
      this.expire(input.now);
      return false;
    }
    if (!input.codeMatches) {
      this.attemptsValue += 1;
      if (this.attemptsValue >= this.data.maxAttempts) this.statusValue = 'LOCKED';
      this.lastTransitionAtValue = input.now;
      return false;
    }
    this.statusValue = 'VERIFIED';
    this.verifiedAtValue = input.now;
    this.lastTransitionAtValue = input.now;
    return true;
  }

  public consume(now: number): void {
    invariant(this.statusValue === 'VERIFIED', 'TRANSACTION_NOT_CONSUMABLE', 'Only a verified transaction can be consumed.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) {
      this.expire(now);
      invariant(false, 'TRANSACTION_EXPIRED', 'Transaction expired before consumption.');
    }
    this.statusValue = 'CONSUMED';
    this.consumedAtValue = now;
    this.lastTransitionAtValue = now;
  }

  public cancel(now: number): void {
    invariant(this.statusValue === 'PENDING_DELIVERY' || this.statusValue === 'ISSUED', 'TRANSACTION_NOT_CANCELLABLE', 'Transaction cannot be cancelled in its current state.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) {
      this.expire(now);
      return;
    }
    this.statusValue = 'CANCELLED';
    this.lastTransitionAtValue = now;
  }

  public expire(now: number): boolean {
    this.assertTime(now);
    if ((this.statusValue === 'PENDING_DELIVERY' || this.statusValue === 'ISSUED' || this.statusValue === 'VERIFIED') && now >= this.data.expiresAt) {
      this.statusValue = 'EXPIRED';
      this.lastTransitionAtValue = now;
      return true;
    }
    return false;
  }

  private assertTime(now: number): void {
    invariant(Number.isFinite(now) && now >= this.data.createdAt, 'INVALID_ARGUMENT', 'Current time is invalid.');
    invariant(now >= this.lastTransitionAtValue, 'TIME_NOT_MONOTONIC', 'Time cannot move backwards.');
  }

  public get id(): string { return this.data.transactionId; }
  public get consumerId(): string { return this.data.consumerId; }
  public get purpose(): string { return this.data.purpose; }
  public get channel(): OtpIssueSnapshot['channel'] { return this.data.channel; }
  public get targetBinding(): string { return this.data.targetBinding; }
  public get flowId(): string { return this.data.flowId; }
  public get correlationId(): string { return this.data.correlationId; }
  public get idempotencyKey(): string { return this.data.idempotencyKey; }
  public get codeDigest(): string { return this.data.codeDigest; }
  public get createdAt(): number { return this.data.createdAt; }
  public get expiresAt(): number { return this.data.expiresAt; }
  public get maxAttempts(): number { return this.data.maxAttempts; }
  public get resendNotBefore(): number { return this.data.resendNotBefore; }
  public get assurance(): OtpIssueSnapshot['assurance'] { return this.data.assurance; }
  public get assertionKind(): string | undefined { return this.data.assertionKind; }
  public get policyVersion(): string { return this.data.policyVersion; }
  public get status(): OtpTransactionStatus { return this.statusValue; }
  public get attempts(): number { return this.attemptsValue; }
  public get verifiedAt(): number | null { return this.verifiedAtValue; }
  public get consumedAt(): number | null { return this.consumedAtValue; }
}
