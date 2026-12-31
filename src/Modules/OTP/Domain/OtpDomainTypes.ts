/**
 * Pure OTP domain primitives. No runtime, framework or infrastructure imports.
 */
export type OtpTransactionStatus =
  | 'PENDING_DELIVERY'
  | 'ISSUED'
  | 'VERIFIED'
  | 'CONSUMED'
  | 'EXPIRED'
  | 'LOCKED'
  | 'DELIVERY_FAILED'
  | 'CANCELLED';

export type OtpReceiptStatus = 'ACTIVE' | 'CONSUMED' | 'EXPIRED' | 'REVOKED';
export type OtpAssurance = 'standard' | 'elevated' | 'high';
export type OtpChannel = 'email' | 'sms';

export interface OtpEventMetadata {
  readonly eventId: string;
  readonly operationId: string;
  readonly correlationId: string;
  readonly occurredAt: number;
  readonly causationId?: string;
  /** Original event being compensated; compensation is append-only, never deletion. */
  readonly compensatesEventId?: string;
}

export interface OtpIssueSnapshot {
  readonly transactionId: string;
  readonly consumerId: string;
  readonly purpose: string;
  readonly channel: OtpChannel;
  /** Opaque keyed digest/fingerprint. Raw target must never enter the domain. */
  readonly targetBinding: string;
  readonly flowId: string;
  readonly correlationId: string;
  readonly idempotencyKey: string;
  /** Opaque keyed digest of the OTP. Raw OTP must never enter the domain. */
  readonly codeDigest: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly maxAttempts: number;
  readonly resendNotBefore: number;
  readonly assurance: OtpAssurance;
  readonly assertionKind?: string;
  readonly policyVersion: string;
}

export interface OtpVerificationInput {
  readonly now: number;
  /** Produced by the trusted cryptographic adapter; never by a consumer. */
  readonly codeMatches: boolean;
  readonly receiptId?: string;
  readonly receiptExpiresAt?: number;
}

export interface OtpReceiptSnapshot {
  readonly receiptId: string;
  readonly transactionId: string;
  readonly consumerId: string;
  readonly purpose: string;
  readonly flowId: string;
  readonly targetBinding: string;
  readonly correlationId: string;
  readonly assurance: OtpAssurance;
  readonly assertionKind?: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly policyVersion: string;
}

export interface OtpPolicySnapshot {
  readonly version: string;
  readonly enabled: boolean;
  readonly allowedConsumers: readonly string[];
  readonly allowedPurposes: readonly string[];
  readonly allowedChannels: readonly OtpChannel[];
  readonly allowedAssertionKinds: readonly string[];
  readonly maxTtlSeconds: number;
  readonly minTtlSeconds: number;
  readonly maxAttempts: number;
  readonly resendCooldownSeconds: number;
  readonly receiptTtlSeconds: number;
  readonly maxConcurrentTransactionsPerFlow: number;
  readonly allowedAssurance: readonly OtpAssurance[];
}
