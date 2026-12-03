import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import { parseDomainEventEnvelope, type DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { EventRetentionSnapshot } from '../Contracts/EventRetentionPolicy.js';
import type { OutboxClaim, OutboxPersistencePort, StoredOutboxEvent } from './OutboxPersistencePort.js';

const COLLECTION_NAME = 'shared_domain_event_outbox';

@Injectable()
export class MongoDomainEventOutboxStore implements OutboxPersistencePort {
  private readonly collection: ReturnType<Connection['collection']>;

  constructor(@InjectConnection() private readonly connection: Connection) {
    this.collection = this.connection.collection(COLLECTION_NAME);
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex(
      { eventId: 1 },
      { unique: true, name: 'uniq_shared_outbox_event_id' },
    );
    await this.collection.createIndex(
      { status: 1, availableAt: 1, occurredAt: 1 },
      { name: 'shared_outbox_claim_due_idx', partialFilterExpression: { status: { $in: ['PENDING', 'PROCESSING'] } } },
    );
    await this.collection.createIndex(
      { status: 1, leaseUntil: 1 },
      { name: 'shared_outbox_lease_expiry_idx', partialFilterExpression: { status: 'PROCESSING' } },
    );
    await this.collection.createIndex(
      { 'retention.mode': 1, 'retention.expiresAt': 1, status: 1 },
      { name: 'shared_outbox_retention_due_idx', partialFilterExpression: { status: 'PUBLISHED', 'retention.mode': 'TTL', 'retention.legalHold': false } },
    );
    await this.collection.createIndex(
      { tenantId: 1, eventId: 1 },
      { name: 'shared_outbox_tenant_event_idx', sparse: true },
    );
  }

  async append(event: DomainEventEnvelope, retention: EventRetentionSnapshot, session: ClientSession): Promise<void> {
    if (!session || !session.inTransaction()) {
      throw new Error('SHARED_OUTBOX_APPEND_REQUIRES_ACTIVE_TRANSACTION');
    }
    const validatedEvent = parseDomainEventEnvelope(event);
    const occurredAt = new Date(validatedEvent.occurredAt);
    if (!retention?.policyId || !/^(0|[1-9][0-9]{0,127})$/.test(retention.retentionScore) ||
        !Number.isSafeInteger(retention.policyVersion) || retention.policyVersion < 1 ||
        typeof retention.legalHold !== 'boolean') {
      throw new TypeError('A valid resolved event retention snapshot is required.');
    }
    if (retention.mode === 'PERMANENT') {
      if (retention.ttlSeconds !== null || retention.expiresAt !== null) {
        throw new TypeError('PERMANENT retention cannot have a TTL or expiry date.');
      }
    } else if (retention.mode === 'TTL') {
      if (!Number.isSafeInteger(retention.ttlSeconds) || (retention.ttlSeconds as number) < 1 ||
          !(retention.expiresAt instanceof Date) ||
          retention.expiresAt.getTime() !== occurredAt.getTime() + (retention.ttlSeconds as number) * 1000) {
        throw new TypeError('TTL retention snapshot must have an expiry derived from occurredAt and ttlSeconds.');
      }
    } else {
      throw new TypeError('Unsupported event retention mode.');
    }

    const document: StoredOutboxEvent = {
      eventId: validatedEvent.eventId,
      operationId: validatedEvent.operationId,
      correlationId: validatedEvent.correlationId,
      ...(validatedEvent.causationId ? { causationId: validatedEvent.causationId } : {}),
      ...(validatedEvent.tenantId ? { tenantId: validatedEvent.tenantId } : {}),
      module: validatedEvent.module,
      eventName: validatedEvent.eventName,
      schemaVersion: validatedEvent.schemaVersion,
      occurredAt,
      payload: structuredClone(validatedEvent.payload),
      status: 'PENDING',
      createdAt: new Date(),
      availableAt: new Date(),
      attemptCount: 0,
      leaseGeneration: 0,
      leaseToken: null,
      leaseUntil: null,
      publishedAt: null,
      lastErrorCode: null,
      retention: {
        ...retention,
        expiresAt: retention.expiresAt ? new Date(retention.expiresAt) : null,
      },
    };
    await this.collection.insertOne(document as never, { session });
  }

  async claimNext(options: { now?: Date; leaseMs: number; tenantId?: string }): Promise<OutboxClaim | null> {
    const now = options.now ?? new Date();
    if (!Number.isFinite(now.getTime()) || !Number.isSafeInteger(options.leaseMs) || options.leaseMs < 1000 || options.leaseMs > 15 * 60_000) {
      throw new TypeError('A valid claim time and leaseMs between 1000 and 900000 are required.');
    }
    const leaseToken = randomUUID();
    const filter: Record<string, unknown> = {
      $or: [
        { status: 'PENDING', availableAt: { $lte: now } },
        { status: 'PROCESSING', leaseUntil: { $lte: now } },
      ],
    };
    if (options.tenantId) filter.tenantId = options.tenantId;

    const claimed = await this.collection.findOneAndUpdate(
      filter as never,
      {
        $set: { status: 'PROCESSING', leaseToken, leaseUntil: new Date(now.getTime() + options.leaseMs) },
        $inc: { leaseGeneration: 1, attemptCount: 1 },
      } as never,
      { sort: { availableAt: 1, occurredAt: 1 }, returnDocument: 'after' } as never,
    ) as unknown as StoredOutboxEvent | null;
    if (!claimed) return null;
    return { event: claimed, leaseToken, leaseGeneration: claimed.leaseGeneration };
  }

  private leaseFilter(claim: OutboxClaim, now = new Date()): Record<string, unknown> {
    return {
      eventId: claim.event.eventId,
      status: 'PROCESSING',
      leaseToken: claim.leaseToken,
      leaseGeneration: claim.leaseGeneration,
      leaseUntil: { $gt: now },
      ...(claim.event.tenantId ? { tenantId: claim.event.tenantId } : {}),
    };
  }

  async acknowledge(claim: OutboxClaim, publishedAt = new Date()): Promise<boolean> {
    const result = await this.collection.updateOne(
      this.leaseFilter(claim) as never,
      { $set: { status: 'PUBLISHED', publishedAt, leaseToken: null, leaseUntil: null, lastErrorCode: null } } as never,
    );
    return result.matchedCount === 1;
  }

  async reschedule(claim: OutboxClaim, options: { availableAt: Date; errorCode: string }): Promise<boolean> {
    if (!Number.isFinite(options.availableAt.getTime()) || !/^[A-Z0-9_.-]{1,100}$/.test(options.errorCode)) {
      throw new TypeError('A valid retry time and normalized error code are required.');
    }
    const result = await this.collection.updateOne(
      this.leaseFilter(claim) as never,
      { $set: { status: 'PENDING', availableAt: options.availableAt, leaseToken: null, leaseUntil: null, lastErrorCode: options.errorCode } } as never,
    );
    return result.matchedCount === 1;
  }

  async markFailed(claim: OutboxClaim, errorCode: string): Promise<boolean> {
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode)) throw new TypeError('A normalized error code is required.');
    const result = await this.collection.updateOne(
      this.leaseFilter(claim) as never,
      { $set: { status: 'FAILED', leaseToken: null, leaseUntil: null, lastErrorCode: errorCode } } as never,
    );
    return result.matchedCount === 1;
  }

  async purgeExpiredPublished(options: { now?: Date; limit?: number; tenantId?: string } = {}): Promise<number> {
    const now = options.now ?? new Date();
    const limit = options.limit ?? 500;
    if (!Number.isFinite(now.getTime()) || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      throw new TypeError('A valid purge time and limit between 1 and 5000 are required.');
    }
    const filter: Record<string, unknown> = {
      status: 'PUBLISHED',
      'retention.mode': 'TTL',
      'retention.legalHold': false,
      'retention.expiresAt': { $lte: now },
      leaseToken: null,
    };
    if (options.tenantId) filter.tenantId = options.tenantId;
    const candidates = await this.collection.find(filter as never).project({ eventId: 1 }).limit(limit).toArray();
    let deleted = 0;
    for (const candidate of candidates) {
      const result = await this.collection.deleteOne({
        ...filter,
        eventId: candidate.eventId,
        status: 'PUBLISHED',
        'retention.mode': 'TTL',
        'retention.legalHold': false,
        'retention.expiresAt': { $lte: now },
      } as never);
      deleted += result.deletedCount;
    }
    return deleted;
  }
}
