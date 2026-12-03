import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';

export interface DurableDomainEventEnvelope {
  eventId: string;
  eventName: string;
  schemaVersion: number;
  correlationId?: string | null;
}

export type DomainEventInboxResult = 'PROCESSED' | 'DUPLICATE';


/**
 * Durable consumer-side idempotency for MongoDB-owned effects.
 *
 * The inbox receipt and every local business write performed by the callback
 * MUST use the supplied ClientSession. They commit or roll back together.
 * Never perform HTTP/SMS/email/payment-provider calls inside the callback:
 * write a downstream outbox record in this transaction and deliver it with
 * its own provider-level idempotency key instead.
 */
@Injectable()
export class MongoDomainEventInboxService implements OnModuleInit {
  private readonly collection: ReturnType<Connection['collection']>;

  constructor(@InjectConnection() private readonly connection: Connection) {
    this.collection = this.connection.collection('domain_event_inbox');
  }

  async onModuleInit(): Promise<void> {
    await this.collection.createIndex(
      { consumerName: 1, eventId: 1 },
      { unique: true, name: 'uniq_domain_event_inbox_consumer_event' },
    );
  }

  async consume(
    consumerName: string,
    event: DurableDomainEventEnvelope,
    applyLocalEffects: (session: ClientSession) => Promise<void>,
  ): Promise<DomainEventInboxResult> {
    if (!consumerName.trim() || !event.eventId.trim() || !event.eventName.trim()) {
      throw new TypeError('A consumer name, eventId and eventName are required.');
    }
    if (!Number.isInteger(event.schemaVersion) || event.schemaVersion < 1) {
      throw new TypeError('A supported positive event schemaVersion is required.');
    }

    try {
      await this.connection.transaction(async (session) => {
        const now = new Date();
        await this.collection.insertOne({
          consumerName,
          eventId: event.eventId,
          eventName: event.eventName,
          schemaVersion: event.schemaVersion,
          correlationId: event.correlationId ?? null,
          status: 'PROCESSING',
          receivedAt: now,
        }, { session });

        await applyLocalEffects(session);

        const acknowledged = await this.collection.updateOne(
          { consumerName, eventId: event.eventId, status: 'PROCESSING' },
          { $set: { status: 'PROCESSED', processedAt: new Date() } },
          { session },
        );
        if (acknowledged.modifiedCount !== 1) {
          throw new Error('DOMAIN_EVENT_INBOX_ACKNOWLEDGEMENT_FAILED');
        }
      });

      return 'PROCESSED';
    } catch (error) {
      const candidates = [error, (error as { cause?: unknown })?.cause]
        .filter((candidate): candidate is { code?: number; keyPattern?: Record<string, number>; message?: string } =>
          Boolean(candidate && typeof candidate === 'object'));
      const isInboxUniqueConflict = candidates.some(candidate =>
        candidate.code === 11000 && (
          (candidate.keyPattern?.consumerName === 1 && candidate.keyPattern?.eventId === 1) ||
          candidate.message?.includes('uniq_domain_event_inbox_consumer_event') === true
        ));
      if (isInboxUniqueConflict) {
        const receipt = await this.collection.findOne({ consumerName, eventId: event.eventId });
        if (!receipt) throw error;
        if (
          receipt.eventName !== event.eventName ||
          receipt.schemaVersion !== event.schemaVersion ||
          (receipt.correlationId ?? null) !== (event.correlationId ?? null)
        ) {
          throw new Error('DOMAIN_EVENT_IDENTITY_CONFLICT');
        }
        return 'DUPLICATE';
      }
      throw error;
    }
  }
}
