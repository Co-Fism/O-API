export interface RetryPolicyOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_OUTBOX_RETRY_POLICY: Readonly<RetryPolicyOptions> = Object.freeze({
  maxAttempts: 12,
  baseDelayMs: 1_000,
  maxDelayMs: 15 * 60_000,
});

/** Full-jitter exponential backoff; random is injectable for deterministic tests. */
export function calculateRetryDelayMs(
  attemptNumber: number,
  options: RetryPolicyOptions = DEFAULT_OUTBOX_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1 || options.maxAttempts > 100 ||
      !Number.isSafeInteger(options.baseDelayMs) || options.baseDelayMs < 1 ||
      !Number.isSafeInteger(options.maxDelayMs) || options.maxDelayMs < options.baseDelayMs ||
      !Number.isSafeInteger(attemptNumber) || attemptNumber < 1 || attemptNumber > options.maxAttempts) {
    throw new TypeError('Invalid bounded outbox retry policy or attempt number.');
  }
  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new TypeError('Retry random source must return a number in [0, 1).');
  }
  const exponent = Math.min(attemptNumber - 1, 52);
  const ceiling = Math.min(options.maxDelayMs, options.baseDelayMs * (2 ** exponent));
  return Math.floor(sample * (ceiling + 1));
}
