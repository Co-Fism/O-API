import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { OutboxClaim, OutboxPersistencePort, StoredOutboxEvent } from '../Persistence/OutboxPersistencePort.js';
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

    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1000 || this.leaseMs > 15 * 60_000 ||
        !Number.isSafeInteger(this.publishTimeoutMs) || this.publishTimeoutMs < 1 || this.publishTimeoutMs >= this.leaseMs ||
        !Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 32 ||
        !Number.isSafeInteger(this.maxEventsPerBatch) || this.maxEventsPerBatch < 1 || this.maxEventsPerBatch > 1000) {
      throw new TypeError('Invalid dispatcher bounds: lease, timeout, concurrency and batch size must be finite and bounded.');
    }
    if (!Number.isSafeInteger(this.retryPolicy.maxAttempts) || this.retryPolicy.maxAttempts < 1 || this.retryPolicy.maxAttempts > 100) {
      throw new TypeError('Dispatcher maxAttempts must be between 1 and 100.');
    }
  }

  async dispatchOne(tenantId?: string): Promise<DispatchOutcome> {
    const claim = await this.outbox.claimNext({ leaseMs: this.leaseMs, ...(tenantId ? { tenantId } : {}) });
    if (!claim) return { status: 'IDLE' };
    return this.publishClaim(claim);
  }

  async runBatch(tenantId?: string): Promise<DispatchOutcome[]> {
    const outcomes: DispatchOutcome[] = [];
    let claimedCount = 0;
    const worker = async (): Promise<void> => {
      while (claimedCount < this.maxEventsPerBatch) {
        // JavaScript's synchronous increment makes this local batch budget race-safe.
        const reservation = claimedCount++;
        if (reservation >= this.maxEventsPerBatch) return;
        const outcome = await this.dispatchOne(tenantId);
        if (outcome.status === 'IDLE') return;
        outcomes.push(outcome);
      }
    };
    await Promise.all(Array.from({ length: this.concurrency }, () => worker()));
    return outcomes;
  }

  private async publishClaim(claim: OutboxClaim): Promise<DispatchOutcome> {
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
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
      const acknowledged = await this.outbox.acknowledge(claim);
      return acknowledged
        ? { status: 'PUBLISHED', eventId: claim.event.eventId, attemptId: claim.attemptId }
        : { status: 'LEASE_LOST', eventId: claim.event.eventId, attemptId: claim.attemptId };
    } catch (error) {
      const normalized = error instanceof NonRetryablePublishError || error instanceof RetryablePublishError
        ? error.errorCode
        : 'PUBLISHER_UNCLASSIFIED_FAILURE';
      if (error instanceof NonRetryablePublishError || claim.event.attemptCount >= this.retryPolicy.maxAttempts) {
        const failed = await this.outbox.markFailed(claim, normalized === 'PUBLISH_TIMEOUT' ? 'PUBLISH_TIMEOUT' : normalized);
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
    } finally {
      if (timeout) clearTimeout(timeout);
      controller.abort();
    }
  }
}
