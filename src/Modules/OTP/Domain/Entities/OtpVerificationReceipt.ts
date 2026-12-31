import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpAggregateRoot } from './OtpEntity.js';
import { OtpReceiptId } from '../ValueObjects/OtpIdentifiers.js';
import type { OtpEventMetadata, OtpReceiptSnapshot, OtpReceiptStatus } from '../OtpDomainTypes.js';

function normalizeRequired(value: string, label: string, maxLength = 256): string {
  const normalized = value.trim();
  invariant(normalized.length > 0 && normalized.length <= maxLength, 'INVALID_ARGUMENT', `${label} is invalid.`);
  return normalized;
}

/** Independently persisted one-time proof with its own concurrency/version boundary. */
export class OtpVerificationReceipt extends OtpAggregateRoot<OtpReceiptId> {
  private statusValue: OtpReceiptStatus = 'ACTIVE';
  private lastTransitionAtValue: number;

  private constructor(private readonly data: OtpReceiptSnapshot) {
    super(new OtpReceiptId(data.receiptId));
    this.lastTransitionAtValue = data.issuedAt;
  }

  public static issue(data: OtpReceiptSnapshot, metadata: OtpEventMetadata): OtpVerificationReceipt {
    invariant(Number.isSafeInteger(data.issuedAt) && data.issuedAt >= 0
      && Number.isSafeInteger(data.expiresAt) && data.expiresAt > data.issuedAt,
    'INVALID_ARGUMENT', 'Receipt expiry must follow a valid issue time.');
    invariant(data.assurance === 'standard' || data.assurance === 'elevated' || data.assurance === 'high',
      'INVALID_ARGUMENT', 'Receipt assurance is invalid.');
    invariant(metadata.occurredAt === data.issuedAt, 'INVALID_ARGUMENT', 'Receipt issue event time must match issue time.');
    invariant(metadata.correlationId === data.correlationId.trim(), 'BINDING_MISMATCH', 'Receipt issue event correlation does not match its transaction.');

    const normalized: OtpReceiptSnapshot = Object.freeze({
      receiptId: normalizeRequired(data.receiptId, 'Receipt ID', 128),
      transactionId: normalizeRequired(data.transactionId, 'Transaction ID', 128),
      consumerId: normalizeRequired(data.consumerId, 'Consumer ID', 128),
      purpose: normalizeRequired(data.purpose, 'Purpose', 128),
      flowId: normalizeRequired(data.flowId, 'Flow ID', 128),
      targetBinding: normalizeRequired(data.targetBinding, 'Target binding'),
      correlationId: normalizeRequired(data.correlationId, 'Correlation ID', 128),
      assurance: data.assurance,
      ...(data.assertionKind === undefined ? {} : { assertionKind: normalizeRequired(data.assertionKind, 'Assertion kind') }),
      issuedAt: data.issuedAt,
      expiresAt: data.expiresAt,
      policyVersion: normalizeRequired(data.policyVersion, 'Policy version', 128),
    });
    const receipt = new OtpVerificationReceipt(normalized);
    receipt.assertCanRecordEvent(metadata, data.issuedAt);
    receipt.recordEvent('Otp.VerificationReceiptIssued', data.issuedAt, metadata, receipt.eventPayload());
    return receipt;
  }

  public assertBinding(expected: {
    consumerId: string;
    purpose: string;
    flowId: string;
    targetBinding: string;
  }, now: number): void {
    invariant(Number.isSafeInteger(now) && now >= this.data.issuedAt, 'INVALID_ARGUMENT', 'Receipt validation time is invalid.');
    invariant(now >= this.lastTransitionAtValue, 'TIME_NOT_MONOTONIC', 'Receipt time cannot move backwards.');
    invariant(this.statusValue === 'ACTIVE', this.statusValue === 'CONSUMED' ? 'RECEIPT_ALREADY_CONSUMED' : this.statusValue === 'REVOKED' ? 'RECEIPT_REVOKED' : 'RECEIPT_EXPIRED', 'Receipt is not active.');
    invariant(now < this.data.expiresAt, 'RECEIPT_EXPIRED', 'Receipt has expired.');
    invariant(
      this.data.consumerId === expected.consumerId
        && this.data.purpose === expected.purpose
        && this.data.flowId === expected.flowId
        && this.data.targetBinding === expected.targetBinding,
      'BINDING_MISMATCH',
      'Receipt binding does not match the requested context.',
    );
  }

  public consume(expected: {
    consumerId: string;
    purpose: string;
    flowId: string;
    targetBinding: string;
  }, now: number, metadata: OtpEventMetadata): void {
    this.assertBinding(expected, now);
    this.assertEventContext(metadata, now);
    this.statusValue = 'CONSUMED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.VerificationReceiptConsumed', now, metadata, this.eventPayload());
  }

  public revoke(now: number, metadata: OtpEventMetadata): void {
    invariant(this.statusValue === 'ACTIVE', 'RECEIPT_INVALID', 'Only an active receipt can be revoked.');
    this.assertTime(now);
    invariant(now < this.data.expiresAt, 'RECEIPT_EXPIRED', 'Expired receipt cannot be revoked; expire it explicitly.');
    this.assertEventContext(metadata, now);
    this.statusValue = 'REVOKED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.VerificationReceiptRevoked', now, metadata, this.eventPayload());
  }

  public expire(now: number, metadata: OtpEventMetadata): boolean {
    this.assertTime(now);
    if (this.statusValue !== 'ACTIVE' || now < this.data.expiresAt) return false;
    this.assertEventContext(metadata, now);
    this.statusValue = 'EXPIRED';
    this.lastTransitionAtValue = now;
    this.recordEvent('Otp.VerificationReceiptExpired', now, metadata, this.eventPayload());
    return true;
  }

  private assertTime(now: number): void {
    invariant(Number.isSafeInteger(now) && now >= this.data.issuedAt, 'INVALID_ARGUMENT', 'Receipt transition time is invalid.');
    invariant(now >= this.lastTransitionAtValue, 'TIME_NOT_MONOTONIC', 'Receipt time cannot move backwards.');
  }

  private assertEventContext(metadata: OtpEventMetadata, now: number): void {
    invariant(metadata.correlationId === this.data.correlationId, 'BINDING_MISMATCH', 'Receipt event correlation does not match its transaction.');
    this.assertCanRecordEvent(metadata, now);
  }

  private eventPayload(): Readonly<Record<string, unknown>> {
    return {
      transactionId: this.data.transactionId,
      consumerId: this.data.consumerId,
      purpose: this.data.purpose,
      flowId: this.data.flowId,
      status: this.statusValue,
      attempts: 0,
      policyVersion: this.data.policyVersion,
    };
  }

  public get id(): string { return this.data.receiptId; }
  public get transactionId(): string { return this.data.transactionId; }
  public get consumerId(): string { return this.data.consumerId; }
  public get purpose(): string { return this.data.purpose; }
  public get flowId(): string { return this.data.flowId; }
  public get targetBinding(): string { return this.data.targetBinding; }
  public get correlationId(): string { return this.data.correlationId; }
  public get assurance(): OtpReceiptSnapshot['assurance'] { return this.data.assurance; }
  public get assertionKind(): string | undefined { return this.data.assertionKind; }
  public get issuedAt(): number { return this.data.issuedAt; }
  public get expiresAt(): number { return this.data.expiresAt; }
  public get policyVersion(): string { return this.data.policyVersion; }
  public get status(): OtpReceiptStatus { return this.statusValue; }
}
