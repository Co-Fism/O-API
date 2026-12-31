import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpAggregateRoot } from './OtpEntity.js';
import { OtpTransactionId } from '../ValueObjects/OtpIdentifiers.js';
import type { OtpEventMetadata, OtpIssueSnapshot, OtpTransactionStatus, OtpVerificationInput } from '../OtpDomainTypes.js';

function normalizeRequired(value: string, label: string): string {
  const normalized = value.trim();
  invariant(normalized.length > 0 && normalized.length <= 512, 'INVALID_ARGUMENT', `${label} is invalid.`);
  return normalized;
}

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
    invariant(Number.isFinite(data.createdAt) && data.createdAt >= 0
      && Number.isFinite(data.expiresAt) && data.expiresAt > data.createdAt,
    'INVALID_ARGUMENT', 'Transaction expiry must follow a valid creation time.');
    invariant(Number.isInteger(data.maxAttempts) && data.maxAttempts > 0, 'INVALID_ARGUMENT', 'Attempt limit must be positive.');
    invariant(Number.isFinite(data.resendNotBefore) && data.resendNotBefore >= data.createdAt,
      'INVALID_ARGUMENT', 'Transaction resend time is invalid.');
    invariant(data.channel === 'email' || data.channel === 'sms', 'INVALID_ARGUMENT', 'Transaction channel is invalid.');
    invariant(data.assurance === 'standard' || data.assurance === 'elevated' || data.assurance === 'high',
      'INVALID_ARGUMENT', 'Transaction assurance is invalid.');

    const normalized: OtpIssueSnapshot = Object.freeze({
      transactionId: normalizeRequired(data.transactionId, 'Transaction ID'),
      consumerId: normalizeRequired(data.consumerId, 'Consumer ID'),
      purpose: normalizeRequired(data.purpose, 'Purpose'),
      channel: data.channel,
      targetBinding: normalizeRequired(data.targetBinding, 'Target binding'),
      flowId: normalizeRequired(data.flowId, 'Flow ID'),
      correlationId: normalizeRequired(data.correlationId, 'Correlation ID'),
      idempotencyKey: normalizeRequired(data.idempotencyKey, 'Idempotency key'),
      codeDigest: normalizeRequired(data.codeDigest, 'Code digest'),
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
      maxAttempts: data.maxAttempts,
      resendNotBefore: data.resendNotBefore,
      assurance: data.assurance,
      ...(data.assertionKind === undefined ? {} : { assertionKind: normalizeRequired(data.assertionKind, 'Assertion kind') }),
      policyVersion: normalizeRequired(data.policyVersion, 'Policy version'),
    });
    return new OtpTransaction(normalized);
  }

  public markDeliveryAccepted(now: number, metadata: OtpEventMetadata): void {
    invariant(this.statusValue === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Transaction is not awaiting delivery.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) {
      this.expire(now, metadata);
      invariant(false, 'TRANSACTION_EXPIRED', 'Transaction expired before delivery acceptance.');
    }
    this.assertEventContext(metadata, now);
    this.statusValue = 'ISSUED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.TransactionIssued', now, metadata, this.eventPayload());
  }

  public markDeliveryFailed(now: number, metadata: OtpEventMetadata): void {
    invariant(this.statusValue === 'PENDING_DELIVERY', 'TRANSACTION_NOT_ISSUABLE', 'Transaction is not awaiting delivery.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) { this.expire(now, metadata); return; }
    this.assertEventContext(metadata, now);
    this.statusValue = 'DELIVERY_FAILED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.TransactionDeliveryFailed', now, metadata, this.eventPayload());
  }

  public recordVerification(input: OtpVerificationInput, metadata: OtpEventMetadata): boolean {
    invariant(this.statusValue === 'ISSUED', 'TRANSACTION_NOT_VERIFIABLE', 'Transaction is not in an issued state.');
    invariant(typeof input.codeMatches === 'boolean', 'INVALID_ARGUMENT', 'Verification comparison result is invalid.');
    this.assertTime(input.now);
    if (input.now >= this.data.expiresAt) { this.expire(input.now, metadata); return false; }
    if (!input.codeMatches) {
      this.assertEventContext(metadata, input.now);
      this.attemptsValue += 1;
      if (this.attemptsValue >= this.data.maxAttempts) this.statusValue = 'LOCKED';
      this.lastTransitionAtValue = input.now;
      this.recordEvent(this.statusValue === 'LOCKED' ? 'Otp.TransactionLocked' : 'Otp.TransactionVerificationRejected', input.now, metadata, this.eventPayload());
      return false;
    }
    this.assertEventContext(metadata, input.now);
    this.statusValue = 'VERIFIED';
    this.verifiedAtValue = input.now;
    this.lastTransitionAtValue = input.now;
    this.recordEvent('Otp.TransactionVerified', input.now, metadata, this.eventPayload());
    return true;
  }

  public consume(now: number, metadata: OtpEventMetadata): void {
    invariant(this.statusValue === 'VERIFIED', 'TRANSACTION_NOT_CONSUMABLE', 'Only a verified transaction can be consumed.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) { this.expire(now, metadata); invariant(false, 'TRANSACTION_EXPIRED', 'Transaction expired before consumption.'); }
    this.assertEventContext(metadata, now);
    this.statusValue = 'CONSUMED';
    this.consumedAtValue = now;
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.TransactionConsumed', now, metadata, this.eventPayload());
  }

  public cancel(now: number, metadata: OtpEventMetadata): void {
    invariant(this.statusValue === 'PENDING_DELIVERY' || this.statusValue === 'ISSUED', 'TRANSACTION_NOT_CANCELLABLE', 'Transaction cannot be cancelled in its current state.');
    this.assertTime(now);
    if (now >= this.data.expiresAt) { this.expire(now, metadata); return; }
    this.assertEventContext(metadata, now);
    this.statusValue = 'CANCELLED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.TransactionCancelled', now, metadata, this.eventPayload());
  }

  public expire(now: number, metadata: OtpEventMetadata): boolean {
    this.assertTime(now);
    if ((this.statusValue === 'PENDING_DELIVERY' || this.statusValue === 'ISSUED' || this.statusValue === 'VERIFIED') && now >= this.data.expiresAt) {
      this.assertEventContext(metadata, now);
      this.statusValue = 'EXPIRED';
      this.lastTransitionAtValue = now;
      this.recordEvent('Otp.TransactionExpired', now, metadata, this.eventPayload());
      return true;
    }
    return false;
  }

  private eventPayload(): Readonly<Record<string, unknown>> {
    return {
      transactionId: this.id,
      consumerId: this.consumerId,
      purpose: this.purpose,
      flowId: this.flowId,
      status: this.statusValue,
      attempts: this.attemptsValue,
      policyVersion: this.policyVersion,
    };
  }

  private assertEventContext(metadata: OtpEventMetadata, now: number): void {
    invariant(metadata.correlationId === this.data.correlationId, 'BINDING_MISMATCH', 'Event correlation does not match transaction.');
    this.assertCanRecordEvent(metadata, now);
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
