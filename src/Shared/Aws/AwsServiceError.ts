export type AwsFailureKind = 'THROTTLED' | 'TRANSIENT' | 'ACCESS_DENIED' | 'NOT_FOUND' | 'CONFLICT' | 'INVALID_REQUEST' | 'UNKNOWN';

export class AwsServiceError extends Error {
  readonly code: string;
  readonly kind: AwsFailureKind;
  readonly retryable: boolean;
  readonly httpStatusCode: number | null;

  constructor(code: string, kind: AwsFailureKind, httpStatusCode: number | null = null) {
    super('AWS_OPERATION_FAILED');
    this.name = 'AwsServiceError';
    this.code = /^[A-Za-z0-9_.-]{1,100}$/.test(code) ? code : 'AWS_UNKNOWN_ERROR';
    this.kind = kind;
    this.retryable = kind === 'THROTTLED' || kind === 'TRANSIENT';
    this.httpStatusCode = httpStatusCode;
  }
}

export function normalizeAwsError(error: unknown): AwsServiceError {
  const value = error && typeof error === 'object' ? error as {
    name?: unknown; Code?: unknown; code?: unknown; $metadata?: { httpStatusCode?: unknown };
  } : {};
  const rawCode = typeof value.name === 'string' ? value.name :
    typeof value.Code === 'string' ? value.Code : typeof value.code === 'string' ? value.code : 'AWS_UNKNOWN_ERROR';
  const status = typeof value.$metadata?.httpStatusCode === 'number' ? value.$metadata.httpStatusCode : null;
  const code = /^[A-Za-z0-9_.-]{1,100}$/.test(rawCode) ? rawCode : 'AWS_UNKNOWN_ERROR';
  if (status === 429 || ['ThrottlingException', 'TooManyRequestsException', 'SlowDown', 'RequestLimitExceeded'].includes(code)) return new AwsServiceError(code, 'THROTTLED', status);
  if (status === 408 || (status !== null && status >= 500) || ['TimeoutError', 'RequestTimeout', 'NetworkingError', 'ECONNRESET', 'ECONNREFUSED', 'ServiceUnavailable'].includes(code)) return new AwsServiceError(code, 'TRANSIENT', status);
  if (status === 403 || ['AccessDenied', 'AccessDeniedException', 'InvalidAccessKeyId'].includes(code)) return new AwsServiceError(code, 'ACCESS_DENIED', status);
  if (status === 404 || ['NotFound', 'NoSuchKey', 'NoSuchBucket', 'ResourceNotFoundException'].includes(code)) return new AwsServiceError(code, 'NOT_FOUND', status);
  if (status === 409 || ['ConflictException', 'ConditionalRequestConflict', 'PreconditionFailed'].includes(code)) return new AwsServiceError(code, 'CONFLICT', status);
  if (status === 400 || code.endsWith('Exception') || code === 'InvalidRequest') return new AwsServiceError(code, 'INVALID_REQUEST', status);
  return new AwsServiceError(code, 'UNKNOWN', status);
}

export async function withAwsErrorMapping<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); } catch (error) {
    if (error instanceof AwsServiceError) throw error;
    throw normalizeAwsError(error);
  }
}
