import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { OutboxClaim, OutboxPersistencePort, StoredOutboxEvent } from '../Persistence/OutboxPersistencePort.js';
import type { MongoReliabilitySignalRecorder } from '../Persistence/MongoReliabilitySignalRecorder.js';
import { DEFAULT_OUTBOX_RETRY_POLICY, calculateRetryDelayMs, type RetryPolicyOptions } from './RetryPolicy.js';
import {
  DomainEventPublisher,
  NonRetryablePublishError,
  RetryablePublishError,
} from './DomainEventPublisher.js';

export interface DispatcherOptions {
  leaseMs?: number;
  publishTimeoutMs?: number;
  concurrency?: number;
  maxEventsPerBatch?: number;
  retryPolicy?: RetryPolicyOptions;
  random?: () => number;
  reliabilityRecorder?: MongoReliabilitySignalRecorder;
}

export type DispatchOutcome =
  | { status: 'IDLE' }
  | { status: 'PUBLISHED'; eventId: string; attemptId: string }
  | { status: 'RETRY_SCHEDULED'; eventId: string; attemptId: string; availableAt: Date }
  | { status: 'FAILED'; eventId: string; attemptId: string; errorCode: string }
  | { status: 'LEASE_LOST'; eventId: string; attemptId: string };

function toEnvelope(event: StoredOutboxEvent): DomainEventEnvelope {
  return Object.freeze({
    eventId: event.eventId,
    operationId: event.operationId,
    correlationId: event.correlationId,
    ...(event.causationId ? { causationId: event.causationId } : {}),
    ...(event.tenantId ? { tenantId: event.tenantId } : {}),
    module: event.module,
    eventName: event.eventName,
    schemaVersion: event.schemaVersion,
    occurredAt: event.occurredAt.toISOString(),
    payload: Object.freeze(structuredClone(event.payload)),
  }) as DomainEventEnvelope;
}

export class MongoDomainEventDispatcher {
  private readonly leaseMs: number;
  private readonly publishTimeoutMs: number;
  private readonly concurrency: number;
  private readonly maxEventsPerBatch: number;
  private readonly retryPolicy: RetryPolicyOptions;
  private readonly random: () => number;
  private readonly reliabilityRecorder: MongoReliabilitySignalRecorder | undefined;

  constructor(
    private readonly outbox: OutboxPersistencePort,
    private readonly publisher: DomainEventPublisher,
    options: DispatcherOptions = {},
  ) {
    this.leaseMs = options.leaseMs ?? 30_000;
    this.publishTimeoutMs = options.publishTimeoutMs ?? 10_000;
    this.concurrency = options.concurrency ?? 4;
    this.maxEventsPerBatch = options.maxEventsPerBatch ?? 100;
    this.retryPolicy = options.retryPolicy ?? DEFAULT_OUTBOX_RETRY_POLICY;
    this.random = options.random ?? Math.random;
    this.reliabilityRecorder = options.reliabilityRecorder;

    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1000 || this.leaseMs > 15 * 60_000 ||
        !Number.isSafeInteger(this.publishTimeoutMs) || this.publishTimeoutMs < 1 || this.publishTimeoutMs + 1000 > this.leaseMs ||
        !Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 32 ||
        !Number.isSafeInteger(this.maxEventsPerBatch) || this.maxEventsPerBatch < 1 || this.maxEventsPerBatch > 1000) {
      throw new TypeError('Invalid dispatcher bounds: lease must exceed publish timeout by at least one second; concurrency and batch size must be finite and bounded.');
    }
    if (!Number.isSafeInteger(this.retryPolicy.maxAttempts) || this.retryPolicy.maxAttempts < 1 || this.retryPolicy.maxAttempts > 100) {
      throw new TypeError('Dispatcher maxAttempts must be between 1 and 100.');
    }
  }

  async dispatchOne(tenantId?: string): Promise<DispatchOutcome> {
    const claim = await this.outbox.claimNext({ leaseMs: this.leaseMs, maxAttempts: this.retryPolicy.maxAttempts, ...(tenantId ? { tenantId } : {}) });
    if (!claim) return { status: 'IDLE' };
    return this.publishClaim(claim);
  }

  async runBatch(tenantId?: string, signal?: AbortSignal): Promise<DispatchOutcome[]> {
    const outcomes: DispatchOutcome[] = [];
    let claimedCount = 0;
    const worker = async (): Promise<void> => {
      while (claimedCount < this.maxEventsPerBatch && !signal?.aborted) {
        // JavaScript's synchronous increment makes this local batch budget race-safe.
        const reservation = claimedCount++;
        if (reservation >= this.maxEventsPerBatch) return;
        const outcome = await this.dispatchOne(tenantId);
        if (outcome.status === 'IDLE') return;
        outcomes.push(outcome);
      }
    };
    // Drain every worker before surfacing a persistence/publisher failure.
    // Promise.all rejects as soon as the first worker fails while sibling
    // workers keep running in the background. The supervisor could then start
    // another batch on top of still-active work, exceeding the configured
    // concurrency and making shutdown/recovery boundaries ambiguous.
    const settled = await Promise.allSettled(
      Array.from({ length: this.concurrency }, () => worker()),
    );
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
    return outcomes;
  }

  /**
   * Long-running polling loop. Aborting stops new claims after the current
   * bounded batch; in-flight publishes are bounded by publishTimeoutMs.
   * Persistence failures intentionally escape so the process supervisor can restart the worker.
   */
  async run(signal: AbortSignal, options: { tenantId?: string; pollIntervalMs?: number } = {}): Promise<void> {
    const pollIntervalMs = options.pollIntervalMs ?? 1000;
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 50 || pollIntervalMs > 60_000) {
      throw new TypeError('pollIntervalMs must be between 50 and 60000 milliseconds.');
    }
    while (!signal.aborted) {
      const outcomes = await this.runBatch(options.tenantId, signal);
      if (signal.aborted) return;
      if (outcomes.length === 0) {
        await new Promise<void>(resolve => {
          const finish = (): void => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, pollIntervalMs);
          signal.addEventListener('abort', finish, { once: true });
        });
      }
    }
  }

  private async publishClaim(claim: OutboxClaim): Promise<DispatchOutcome> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let publishFailed = false;
    let publishError: unknown;
    try {
      const timedOut = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new RetryablePublishError('PUBLISH_TIMEOUT'));
        }, this.publishTimeoutMs);
      });
      await Promise.race([
        this.publisher.publish(toEnvelope(claim.event), { attemptId: claim.attemptId, signal: controller.signal }),
        timedOut,
      ]);
    } catch (error) {
      publishFailed = true;
      publishError = error;
    } finally {
      if (timeout) clearTimeout(timeout);
      controller.abort();
    }

    // Persistence failures are deliberately outside the publisher catch path:
    // an accepted message with a failed DB acknowledgement must be redelivered,
    // not misclassified as a transport failure or hidden by a second DB write.
    if (!publishFailed) {
      const acknowledged = await this.outbox.acknowledge(claim);
      return acknowledged
        ? { status: 'PUBLISHED', eventId: claim.event.eventId, attemptId: claim.attemptId }
        : { status: 'LEASE_LOST', eventId: claim.event.eventId, attemptId: claim.attemptId };
    }

    const normalized = publishError instanceof NonRetryablePublishError || publishError instanceof RetryablePublishError
      ? publishError.errorCode
      : 'PUBLISHER_UNCLASSIFIED_FAILURE';
    // Persist normalized attempt evidence before changing the outbox state.
    // If reporting is unavailable, leave the claim for lease-based recovery.
    if (this.reliabilityRecorder) {
      const terminal = publishError instanceof NonRetryablePublishError ||
        claim.event.attemptCount >= this.retryPolicy.maxAttempts;
      await this.reliabilityRecorder.record({
        category: 'DELIVERY',
        severity: terminal ? 'ERROR' : 'WARNING',
        source: 'SharedEvent.OutboxDispatcher',
        errorCode: normalized,
        eventId: claim.event.eventId,
        operationId: claim.event.operationId,
        ...(claim.event.correlationId ? { correlationId: claim.event.correlationId } : {}),
        ...(claim.event.tenantId ? { tenantId: claim.event.tenantId } : {}),
        subjectId: claim.event.eventId,
        occurredAt: new Date(),
        details: { attemptId: claim.attemptId, attemptCount: claim.event.attemptCount, terminal },
      }, claim.attemptId);
    }
    if (publishError instanceof NonRetryablePublishError || claim.event.attemptCount >= this.retryPolicy.maxAttempts) {
      const failed = await this.outbox.markFailed(claim, normalized);
      return failed
        ? { status: 'FAILED', eventId: claim.event.eventId, attemptId: claim.attemptId, errorCode: normalized }
        : { status: 'LEASE_LOST', eventId: claim.event.eventId, attemptId: claim.attemptId };
    }
    const delay = calculateRetryDelayMs(claim.event.attemptCount, this.retryPolicy, this.random);
    const availableAt = new Date(Date.now() + delay);
    const rescheduled = await this.outbox.reschedule(claim, { availableAt, errorCode: normalized });
    return rescheduled
      ? { status: 'RETRY_SCHEDULED', eventId: claim.event.eventId, attemptId: claim.attemptId, availableAt }
      : { status: 'LEASE_LOST', eventId: claim.event.eventId, attemptId: claim.attemptId };
  }
}
