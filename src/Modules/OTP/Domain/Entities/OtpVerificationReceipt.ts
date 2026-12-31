import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpEntity } from './OtpEntity.js';
import { OtpReceiptId } from '../ValueObjects/OtpIdentifiers.js';
import type { OtpReceiptSnapshot, OtpReceiptStatus } from '../OtpDomainTypes.js';

/** One-time proof that a specific consumer/purpose/flow target was verified. */
export class OtpVerificationReceipt extends OtpEntity<OtpReceiptId> {
  private statusValue: OtpReceiptStatus = 'ACTIVE';
  private lastObservedAtValue: number;

  private constructor(private readonly data: OtpReceiptSnapshot) {
    super(new OtpReceiptId(data.receiptId));
    this.lastObservedAtValue = data.issuedAt;
  }

  public static issue(data: OtpReceiptSnapshot): OtpVerificationReceipt {
    invariant(data.receiptId.trim().length > 0, 'INVALID_ARGUMENT', 'Receipt ID is required.');
    invariant(data.transactionId.trim().length > 0, 'INVALID_ARGUMENT', 'Transaction ID is required.');
    invariant(data.consumerId.trim().length > 0, 'INVALID_ARGUMENT', 'Consumer ID is required.');
    invariant(data.purpose.trim().length > 0, 'INVALID_ARGUMENT', 'Purpose is required.');
    invariant(data.flowId.trim().length > 0, 'INVALID_ARGUMENT', 'Flow ID is required.');
    invariant(data.targetBinding.trim().length > 0, 'INVALID_ARGUMENT', 'Target binding is required.');
    invariant(Number.isFinite(data.issuedAt) && Number.isFinite(data.expiresAt) && data.expiresAt > data.issuedAt, 'INVALID_ARGUMENT', 'Receipt expiry must follow issue time.');
    invariant(data.policyVersion.trim().length > 0, 'INVALID_ARGUMENT', 'Policy version is required.');
    return new OtpVerificationReceipt(Object.freeze({ ...data }));
  }

  public assertBinding(expected: {
    consumerId: string;
    purpose: string;
    flowId: string;
    targetBinding: string;
  }, now: number): void {
    invariant(Number.isFinite(now) && now >= this.data.issuedAt, 'INVALID_ARGUMENT', 'Receipt validation time is invalid.');
    invariant(now >= this.lastObservedAtValue, 'TIME_NOT_MONOTONIC', 'Receipt time cannot move backwards.');
    invariant(this.statusValue === 'ACTIVE', this.statusValue === 'CONSUMED' ? 'RECEIPT_ALREADY_CONSUMED' : this.statusValue === 'REVOKED' ? 'RECEIPT_REVOKED' : 'RECEIPT_EXPIRED', 'Receipt is not active.');
    if (now >= this.data.expiresAt) {
      this.lastObservedAtValue = now;
      this.statusValue = 'EXPIRED';
      invariant(false, 'RECEIPT_EXPIRED', 'Receipt has expired.');
    }
    invariant(
      this.data.consumerId === expected.consumerId
        && this.data.purpose === expected.purpose
        && this.data.flowId === expected.flowId
        && this.data.targetBinding === expected.targetBinding,
      'BINDING_MISMATCH',
      'Receipt binding does not match the requested context.',
    );
    this.lastObservedAtValue = now;
  }

  public consume(expected: {
    consumerId: string;
    purpose: string;
    flowId: string;
    targetBinding: string;
  }, now: number): void {
    this.assertBinding(expected, now);
    this.statusValue = 'CONSUMED';
  }

  public revoke(now: number): void {
    invariant(this.statusValue === 'ACTIVE', 'RECEIPT_INVALID', 'Only an active receipt can be revoked.');
    invariant(Number.isFinite(now) && now >= this.lastObservedAtValue, 'TIME_NOT_MONOTONIC', 'Receipt time cannot move backwards.');
    this.lastObservedAtValue = now;
    if (now >= this.data.expiresAt) {
      this.statusValue = 'EXPIRED';
      invariant(false, 'RECEIPT_EXPIRED', 'Expired receipt cannot be revoked.');
    }
    this.statusValue = 'REVOKED';
  }

  public get id(): string { return this.data.receiptId; }
  public get transactionId(): string { return this.data.transactionId; }
  public get consumerId(): string { return this.data.consumerId; }
  public get purpose(): string { return this.data.purpose; }
  public get flowId(): string { return this.data.flowId; }
  public get targetBinding(): string { return this.data.targetBinding; }
  public get assurance(): OtpReceiptSnapshot['assurance'] { return this.data.assurance; }
  public get assertionKind(): string | undefined { return this.data.assertionKind; }
  public get issuedAt(): number { return this.data.issuedAt; }
  public get expiresAt(): number { return this.data.expiresAt; }
  public get policyVersion(): string { return this.data.policyVersion; }
  public get status(): OtpReceiptStatus { return this.statusValue; }
}
