import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';

export interface EventPublishContext {
  /** Stable only for this one delivery attempt; eventId remains stable across retries. */
  attemptId: string;
  signal: AbortSignal;
}

/**
 * A publisher must resolve only after the transport has durably accepted the
 * message. Consumers still must be idempotent because acceptance can precede
 * a process crash before the outbox acknowledgement.
 */
export interface DomainEventPublisher {
  publish(event: DomainEventEnvelope, context: EventPublishContext): Promise<void>;
}

export class NonRetryablePublishError extends Error {
  constructor(readonly errorCode: string, message = errorCode) {
    super(message);
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode)) {
      throw new TypeError('A normalized non-retryable error code is required.');
    }
    this.name = 'NonRetryablePublishError';
  }
}

export class RetryablePublishError extends Error {
  constructor(readonly errorCode: string, message = errorCode) {
    super(message);
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode)) {
      throw new TypeError('A normalized retryable error code is required.');
    }
    this.name = 'RetryablePublishError';
  }
}
