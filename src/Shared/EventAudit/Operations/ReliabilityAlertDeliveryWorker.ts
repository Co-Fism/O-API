import type {
  MongoReliabilityAlertOutbox,
  ReliabilityAlertClaim,
} from '../Persistence/MongoReliabilityAlertOutbox.js';

export interface ReliabilityAlertSender {
  /** Must be idempotent for the supplied stable alertId. */
  send(alert: ReliabilityAlertClaim): Promise<void>;
}

export interface ReliabilityAlertDeliveryWorkerOptions {
  workerId: string;
  batchSize?: number;
  baseRetryMs?: number;
  maxRetryMs?: number;
  random?: () => number;
  onFailure?: (input: { alertId: string; errorCode: string; attempt: number }) => void;
}

function safeErrorCode(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error
    ? (error as { code?: unknown }).code
    : undefined;
  return typeof code === 'string' && /^[A-Z0-9_.-]{1,100}$/.test(code)
    ? code
    : 'ALERT_DELIVERY_FAILED';
}

/**
 * Bounded at-least-once delivery loop. Lease fencing prevents stale workers
 * from completing a reclaimed message. The stable alertId is the provider
 * idempotency key; duplicate delivery remains possible after send/commit gaps.
 */
export class ReliabilityAlertDeliveryWorker {
  private readonly batchSize: number;
  private readonly baseRetryMs: number;
  private readonly maxRetryMs: number;
  private readonly random: () => number;

  constructor(
    private readonly outbox: MongoReliabilityAlertOutbox,
    private readonly sender: ReliabilityAlertSender,
    private readonly options: ReliabilityAlertDeliveryWorkerOptions,
  ) {
    this.batchSize = options.batchSize ?? 10;
    this.baseRetryMs = options.baseRetryMs ?? 500;
    this.maxRetryMs = options.maxRetryMs ?? 60_000;
    this.random = options.random ?? Math.random;
    const sample = this.random();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(options.workerId) ||
        !Number.isSafeInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 100 ||
        !Number.isSafeInteger(this.baseRetryMs) || this.baseRetryMs < 25 ||
        !Number.isSafeInteger(this.maxRetryMs) || this.maxRetryMs < this.baseRetryMs ||
        this.maxRetryMs > 300_000 || !Number.isFinite(sample) || sample < 0 || sample >= 1) {
      throw new TypeError('RELIABILITY_ALERT_WORKER_OPTIONS_INVALID');
    }
  }

  async pollOnce(): Promise<{ claimed: number; published: number; retried: number; dead: number; stale: number }> {
    const result = { claimed: 0, published: 0, retried: 0, dead: 0, stale: 0 };
    for (let index = 0; index < this.batchSize; index += 1) {
      const claim = await this.outbox.claimNext(this.options.workerId);
      if (!claim) break;
      result.claimed += 1;
      try {
        await this.sender.send(claim);
        if (await this.outbox.markPublished(claim)) result.published += 1;
        else result.stale += 1;
      } catch (error) {
        const errorCode = safeErrorCode(error);
        try {
          this.options.onFailure?.({ alertId: claim.alertId, errorCode, attempt: claim.attempts });
        } catch {
          // Diagnostics callbacks must not alter durable retry behavior.
        }
        const ceiling = Math.min(this.maxRetryMs, this.baseRetryMs * (2 ** Math.min(claim.attempts - 1, 20)));
        const delay = Math.max(25, Math.floor(this.random() * ceiling));
        const outcome = await this.outbox.markFailed(claim, errorCode, new Date(Date.now() + delay));
        if (outcome === 'RETRY') result.retried += 1;
        else if (outcome === 'DEAD') result.dead += 1;
        else result.stale += 1;
      }
    }
    return result;
  }
}
