import { randomUUID } from 'node:crypto';
import type { MongoReliabilitySignalRecorder } from '../Persistence/MongoReliabilitySignalRecorder.js';
import type { RedisStreamDomainEventPollResult } from './RedisStreamDomainEventConsumer.js';

export interface RedisStreamDomainEventPoller {
  pollOnce(): Promise<RedisStreamDomainEventPollResult>;
}

export interface RedisStreamDomainEventConsumerWorkerFailure {
  errorName: string;
  errorCode: string;
  consecutiveFailures: number;
}

export interface RedisStreamDomainEventConsumerWorkerOptions {
  baseErrorBackoffMs?: number;
  maxErrorBackoffMs?: number;
  random?: () => number;
  onError?: (failure: RedisStreamDomainEventConsumerWorkerFailure) => void;
  reliabilityRecorder?: MongoReliabilitySignalRecorder;
  workerId?: string;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout>;
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

function normalizeFailure(error: unknown, consecutiveFailures: number): RedisStreamDomainEventConsumerWorkerFailure {
  const errorName = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(error.name)
    ? error.name
    : 'UnknownError';
  const candidate = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  const errorCode = typeof candidate === 'string' && /^[A-Z0-9_.-]{1,100}$/.test(candidate)
    ? candidate
    : 'CONSUMER_RUNTIME_FAILURE';
  return { errorName, errorCode, consecutiveFailures };
}

/**
 * Supervised long-running poll loop for a Redis Streams consumer.
 *
 * The worker never acknowledges or discards an entry itself. Polling and
 * transaction/ACK ordering remain owned by the consumer. Runtime failures
 * leave Redis PEL state intact and are retried with capped full-jitter
 * backoff. Shutdown stops new polls and waits for the current poll to settle.
 */
export class RedisStreamDomainEventConsumerWorker {
  private running = false;
  private readonly baseErrorBackoffMs: number;
  private readonly maxErrorBackoffMs: number;
  private readonly random: () => number;

  constructor(
    private readonly consumer: RedisStreamDomainEventPoller,
    private readonly options: RedisStreamDomainEventConsumerWorkerOptions = {},
  ) {
    this.baseErrorBackoffMs = options.baseErrorBackoffMs ?? 250;
    this.maxErrorBackoffMs = options.maxErrorBackoffMs ?? 30_000;
    this.random = options.random ?? Math.random;

    const jitterSample = this.random();
    if (!Number.isSafeInteger(this.baseErrorBackoffMs) ||
        this.baseErrorBackoffMs < 25 || this.baseErrorBackoffMs > 10_000 ||
        !Number.isSafeInteger(this.maxErrorBackoffMs) ||
        this.maxErrorBackoffMs < this.baseErrorBackoffMs ||
        this.maxErrorBackoffMs > 120_000 ||
        typeof jitterSample !== 'number' ||
        !Number.isFinite(jitterSample) ||
        jitterSample < 0 || jitterSample >= 1) {
      throw new TypeError('Invalid Redis consumer worker backoff or jitter configuration.');
    }
  }

  async run(signal: AbortSignal): Promise<void> {
    if (!(signal instanceof AbortSignal)) throw new TypeError('A valid AbortSignal is required.');
    if (this.running) throw new Error('REDIS_CONSUMER_WORKER_ALREADY_RUNNING');
    this.running = true;
    let consecutiveFailures = 0;

    const report = (failure: RedisStreamDomainEventConsumerWorkerFailure): void => {
      try {
        this.options.onError?.(failure);
      } catch {
        // An observability callback must never terminate message recovery.
      }
    };

    try {
      while (!signal.aborted) {
        try {
          await this.consumer.pollOnce();
          consecutiveFailures = 0;
        } catch (error) {
          consecutiveFailures = Math.min(consecutiveFailures + 1, 31);
          const failure = normalizeFailure(error, consecutiveFailures);

          // Reliability persistence is best-effort from the supervisor's
          // perspective: its outage must not turn a recoverable poll failure
          // into a fatal worker exit. The source entry remains in the Redis PEL.
          if (this.options.reliabilityRecorder) {
            try {
              await this.options.reliabilityRecorder.record({
                category: 'WORKER',
                severity: consecutiveFailures >= 10 ? 'CRITICAL' : consecutiveFailures >= 3 ? 'ERROR' : 'WARNING',
                source: 'SharedEvent.RedisConsumerWorker',
                errorCode: failure.errorCode,
                subjectId: this.options.workerId ?? 'redis-stream-consumer',
                occurredAt: new Date(),
                details: { errorName: failure.errorName, consecutiveFailures },
              }, randomUUID());
            } catch (recorderError) {
              report(normalizeFailure(recorderError, consecutiveFailures));
            }
          }
          report(failure);

          const ceiling = Math.min(
            this.maxErrorBackoffMs,
            this.baseErrorBackoffMs * (2 ** Math.min(consecutiveFailures - 1, 20)),
          );
          const delay = Math.max(25, Math.floor(this.random() * ceiling));
          await abortableDelay(delay, signal);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
