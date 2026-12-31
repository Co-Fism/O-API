export type OtpDomainErrorCode =
  | 'INVALID_ARGUMENT'
  | 'POLICY_DISABLED'
  | 'CONSUMER_NOT_ALLOWED'
  | 'PURPOSE_NOT_ALLOWED'
  | 'CHANNEL_NOT_ALLOWED'
  | 'ASSERTION_NOT_ALLOWED'
  | 'ASSURANCE_NOT_ALLOWED'
  | 'POLICY_INVALID'
  | 'TRANSACTION_NOT_ISSUABLE'
  | 'TRANSACTION_NOT_VERIFIABLE'
  | 'TRANSACTION_NOT_CONSUMABLE'
  | 'TRANSACTION_NOT_CANCELLABLE'
  | 'TRANSACTION_EXPIRED'
  | 'TRANSACTION_LOCKED'
  | 'TRANSACTION_ALREADY_CONSUMED'
  | 'ATTEMPTS_EXHAUSTED'
  | 'DELIVERY_NOT_ACCEPTED'
  | 'RECEIPT_INVALID'
  | 'RECEIPT_EXPIRED'
  | 'RECEIPT_REVOKED'
  | 'RECEIPT_ALREADY_CONSUMED'
  | 'BINDING_MISMATCH'
  | 'IDEMPOTENCY_CONFLICT'
  | 'FLOW_CONCURRENCY_LIMIT'
  | 'RESEND_COOLDOWN'
  | 'TIME_NOT_MONOTONIC'
  | 'CONCURRENCY_CONFLICT'
  | 'EVENT_SEQUENCE_CONFLICT'
  | 'EVENT_ID_CONFLICT'
  | 'AGGREGATE_VERSION_INVALID';

export class OtpDomainError extends Error {
  public readonly code: OtpDomainErrorCode;
  public constructor(code: OtpDomainErrorCode, message: string) {
    super(message);
    this.name = 'OtpDomainError';
    this.code = code;
  }
}

export function invariant(condition: unknown, code: OtpDomainErrorCode, message: string): asserts condition {
  if (!condition) throw new OtpDomainError(code, message);
}
