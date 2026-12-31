/**
 * Stable, transport-neutral contracts for the central OTP capability.
 *
 * This file intentionally contains types only. It must not import NestJS,
 * Redis, Notification, Auth, User, PCCOTP, or infrastructure implementations.
 *
 * Raw targets and OTP values are sensitive. Implementations and consumers
 * must never place them in logs, traces, audit payloads, or error messages.
 */

export type OtpChannel = 'email' | 'sms';

 /**
  * Purpose identifiers are registered and authorized by PCCOTP policy.
  * A consumer-provided string is a request, never proof of authorization.
  */
export type OtpPurpose = string;

/**
 * Assurance is requested by a consumer and resolved/limited by PCCOTP policy.
 * Consumers cannot grant themselves an assurance level.
 */
export type OtpAssuranceLevel = 'standard' | 'elevated' | 'high';

export interface OtpTarget {
  readonly channel: OtpChannel;
  /** Raw destination; sensitive and excluded from logs/audit records. */
  readonly value: string;
}

export interface OtpRequestContext {
  /** Stable identifier for the consumer-owned workflow. */
  readonly flowId: string;
  /** Server-generated correlation identifier. */
  readonly correlationId: string;
  /** Optional opaque subject reference; never treated as identity proof. */
  readonly subjectRef?: string;
}

export interface OtpAssertionRequest {
  /** Assertion kinds must be explicitly registered and allowed by PCCOTP. */
  readonly kind: string;
  /** Requested level; PCCOTP resolves the effective level from policy. */
  readonly requestedAssurance: OtpAssuranceLevel;
}

export interface OtpIssueCommand {
  /** Consumer-generated stable key for safe retries. */
  readonly idempotencyKey: string;
  readonly purpose: OtpPurpose;
  readonly target: OtpTarget;
  readonly context: OtpRequestContext;
  readonly assertion?: OtpAssertionRequest;
}

export interface OtpIssueResult {
  /** Opaque backend-generated OTP request identifier. */
  readonly requestId: string;
  readonly expiresAt: string;
  /** Means the delivery provider accepted the message, not that a human read it. */
  readonly deliveryStatus: 'accepted';
}

export interface OtpVerifyCommand {
  readonly requestId: string;
  /** OTP value; sensitive and must never be logged. */
  readonly code: string;
  readonly purpose: OtpPurpose;
  readonly context: OtpRequestContext;
}

export interface OtpVerificationReceipt {
  /** Opaque proof/reference; consumers must not decode or construct it. */
  readonly receipt: string;
  readonly receiptId: string;
  readonly purpose: OtpPurpose;
  readonly consumerId: string;
  readonly flowId: string;
  /** Opaque binding to the verified subject/target; not a User ID claim. */
  readonly subjectBinding: string;
  readonly assurance: OtpAssuranceLevel;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export type OtpVerifyResult =
  | {
      readonly verified: true;
      readonly verification: OtpVerificationReceipt;
    }
  | {
      readonly verified: false;
      readonly code: OtpFailureCode;
    };

export type OtpFailureCode =
  | 'OTP_INVALID'
  | 'OTP_EXPIRED'
  | 'OTP_CONSUMED'
  | 'OTP_ATTEMPTS_EXHAUSTED'
  | 'OTP_REQUEST_NOT_FOUND'
  | 'OTP_PURPOSE_MISMATCH'
  | 'OTP_CONTEXT_MISMATCH'
  | 'OTP_CONSUMER_NOT_ALLOWED'
  | 'OTP_PURPOSE_NOT_ALLOWED'
  | 'OTP_ASSERTION_NOT_ALLOWED'
  | 'OTP_RATE_LIMITED'
  | 'OTP_IDEMPOTENCY_CONFLICT'
  | 'OTP_DELIVERY_UNAVAILABLE'
  | 'OTP_PROVIDER_UNAVAILABLE'
  | 'OTP_STORAGE_UNAVAILABLE'
  | 'OTP_POLICY_UNAVAILABLE'
  | 'OTP_TEMPORARILY_UNAVAILABLE';

export interface OtpFailure {
  readonly code: OtpFailureCode;
  /** Safe, non-sensitive diagnostic identifier; never include OTP/target values. */
  readonly incidentId?: string;
}
