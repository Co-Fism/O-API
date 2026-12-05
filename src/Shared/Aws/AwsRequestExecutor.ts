import { AwsServiceError, withAwsErrorMapping } from './AwsServiceError.js';

/** Applies one bounded deadline to every SDK request and aborts the underlying HTTP request on timeout. */
export async function executeAwsRequest<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutCode = 'AWS_REQUEST_TIMEOUT',
): Promise<T> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) {
    throw new TypeError('AWS_REQUEST_TIMEOUT_INVALID');
  }
  return withAwsErrorMapping(async () => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = Promise.resolve().then(() => operation(controller.signal));
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AwsServiceError(timeoutCode, 'TRANSIENT'));
      }, timeoutMs);
    });
    try {
      return await Promise.race([request, deadline]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  });
}
