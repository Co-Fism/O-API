import Redis from 'ioredis';
import { parseDomainEventEnvelope, type DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import {
  NonRetryablePublishError,
  RetryablePublishError,
  type DomainEventPublisher,
  type EventPublishContext,
} from './DomainEventPublisher.js';

/**
 * Redis Streams transport for the shared Outbox.
 *
 * XADD is the broker-acceptance boundary. The stream is deliberately not
 * trimmed here: retention belongs to an explicitly operated consumer policy,
 * not to a producer that cannot know whether every consumer has completed.
 * Delivery is at-least-once. A process may die after XADD and before Mongo ACK;
 * consumers must use the shared transactional Inbox and stable eventId.
 */
export class RedisStreamDomainEventPublisher implements DomainEventPublisher {
  private readonly streamKey: string;

  constructor(
    private readonly redis: Pick<InstanceType<typeof Redis>, 'xadd'>,
    streamKey = 'oapi:domain-events:v1',
  ) {
    if (!/^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/.test(streamKey)) {
      throw new TypeError('A bounded Redis Stream key is required.');
    }
    this.streamKey = streamKey;
  }

  async publish(event: DomainEventEnvelope, context: EventPublishContext): Promise<void> {
    if (context.signal.aborted) {
      throw new RetryablePublishError('PUBLISH_ABORTED');
    }

    let envelope: DomainEventEnvelope;
    let serialized: string;
    try {
      envelope = parseDomainEventEnvelope(event);
      serialized = JSON.stringify(envelope);
      if (typeof serialized !== 'string') throw new TypeError('Event serialization returned no content.');
    } catch {
      throw new NonRetryablePublishError('INVALID_EVENT_ENVELOPE');
    }

    if (context.signal.aborted) {
      throw new RetryablePublishError('PUBLISH_ABORTED');
    }

    try {
      const streamEntryId = await this.redis.xadd(
        this.streamKey,
        '*',
        'eventId',
        envelope.eventId,
        'envelope',
        serialized,
      );
      if (typeof streamEntryId !== 'string' || streamEntryId.length === 0) {
        throw new Error('Redis did not return a Stream entry identity.');
      }
    } catch (error) {
      if (error instanceof RetryablePublishError || error instanceof NonRetryablePublishError) throw error;
      // Redis errors are intentionally normalized; do not leak connection
      // details, credentials or broker topology into event/audit records.
      throw new RetryablePublishError('REDIS_STREAM_PUBLISH_FAILED');
    }
  }
}
