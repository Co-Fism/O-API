import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import { parseDomainEventEnvelope, type DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { EventRetentionSnapshot } from '../Contracts/EventRetentionPolicy.js';
import type { OutboxClaim, OutboxPersistencePort, StoredOutboxEvent } from './OutboxPersistencePort.js';

const COLLECTION_NAME = 'shared_domain_event_outbox';
const ATTEMPT_COLLECTION_NAME = 'shared_domain_event_delivery_attempts';

type DeliveryAttemptDocument = {
  attemptId: string;
  eventId: string;
  operationId: string;
  attemptNumber: number;
  kind: 'AUTOMATIC' | 'RECOVERY';
  outcome: 'STARTED' | 'SUCCEEDED' | 'FAILED' | 'ABANDONED';
  startedAt: Date;
  completedAt: Date | null;
  errorCode: string | null;
};

@Injectable()
export class MongoDomainEventOutboxStore implements OutboxPersistencePort {
  private readonly collection: ReturnType<Connection['collection']>;
  private readonly attempts: ReturnType<Connection['collection']>;

  constructor(@InjectConnection() private readonly connection: Connection) {
    this.collection = this.connection.collection(COLLECTION_NAME);
    this.attempts = this.connection.collection(ATTEMPT_COLLECTION_NAME);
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
    await this.attempts.createIndex(
      { attemptId: 1 },
      { unique: true, name: 'uniq_shared_delivery_attempt_id' },
    );
    await this.attempts.createIndex(
      { eventId: 1, attemptNumber: 1 },
      { unique: true, name: 'uniq_shared_delivery_event_attempt_number' },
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
      currentAttemptId: null,
      publishedAt: null,
      lastErrorCode: null,
      retention: {
        ...retention,
        expiresAt: retention.expiresAt ? new Date(retention.expiresAt) : null,
      },
    };
    await this.collection.insertOne(document as never, { session });
  }

  /**
   * Claim + attempt creation + abandonment of an expired prior attempt are one
   * MongoDB transaction. MongoDB server time is used unless a test clock is
   * explicitly supplied, avoiding cross-worker clock-skew lease decisions.
   */
  async claimNext(options: { now?: Date; leaseMs: number; maxAttempts?: number; tenantId?: string }): Promise<OutboxClaim | null> {
    const maxAttempts = options.maxAttempts ?? 12;
    if ((options.now && !Number.isFinite(options.now.getTime())) ||
        !Number.isSafeInteger(options.leaseMs) || options.leaseMs < 1000 || options.leaseMs > 15 * 60_000 ||
        !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw new TypeError('A valid claim time, leaseMs and maxAttempts are required.');
    }
    const attemptId = randomUUID();
    const leaseToken = randomUUID();
    const session = await this.connection.startSession();
    let result: OutboxClaim | null = null;
    try {
      await session.withTransaction(async () => {
        const exhaustedLease = options.now
          ? { leaseUntil: { $lte: options.now } }
          : { $expr: { $lte: ['$leaseUntil', '$$NOW'] } };
        const exhaustedFilter: Record<string, unknown> = {
          $or: [
            { status: 'PENDING', attemptCount: { $gte: maxAttempts } },
            { status: 'PROCESSING', attemptCount: { $gte: maxAttempts }, ...exhaustedLease },
          ],
        };
        if (options.tenantId) exhaustedFilter.tenantId = options.tenantId;
        const exhausted = await this.collection.find(exhaustedFilter as never, { session } as never)
          .project({ eventId: 1, currentAttemptId: 1 })
          .limit(100)
          .toArray();
        for (const item of exhausted) {
          const failed = await this.collection.updateOne(
            { ...exhaustedFilter, eventId: item.eventId } as never,
            { $set: { status: 'FAILED', leaseToken: null, leaseUntil: null, currentAttemptId: null, lastErrorCode: 'RETRY_BUDGET_EXHAUSTED' } } as never,
            { session },
          );
          if (failed.matchedCount === 1 && item.currentAttemptId) {
            const abandoned = await this.attempts.updateOne(
              { attemptId: item.currentAttemptId, outcome: 'STARTED' } as never,
              { $set: { outcome: 'ABANDONED', completedAt: options.now ?? new Date(), errorCode: null } } as never,
              { session },
            );
            if (abandoned.matchedCount !== 1) {
              throw new Error('SHARED_OUTBOX_EXHAUSTED_ATTEMPT_STATE_MISMATCH');
            }
          }
        }

        const duePending = options.now
          ? { availableAt: { $lte: options.now } }
          : { $expr: { $lte: ['$availableAt', '$$NOW'] } };
        const expiredLease = options.now
          ? { leaseUntil: { $lte: options.now } }
          : { $expr: { $lte: ['$leaseUntil', '$$NOW'] } };
        const filter: Record<string, unknown> = {
          $or: [
            { status: 'PENDING', attemptCount: { $lt: maxAttempts }, ...duePending },
            { status: 'PROCESSING', attemptCount: { $lt: maxAttempts }, ...expiredLease },
          ],
        };
        if (options.tenantId) filter.tenantId = options.tenantId;
        const leaseStart: Date | string = options.now ?? '$$NOW';
        const previous = await this.collection.findOneAndUpdate(
          filter as never,
          [{
            $set: {
              status: 'PROCESSING',
              leaseToken,
              leaseUntil: { $dateAdd: { startDate: leaseStart, unit: 'millisecond', amount: options.leaseMs } },
              leaseGeneration: { $add: [{ $ifNull: ['$leaseGeneration', 0] }, 1] },
              attemptCount: { $add: [{ $ifNull: ['$attemptCount', 0] }, 1] },
              currentAttemptId: attemptId,
            },
          }] as never,
          { session, sort: { availableAt: 1, occurredAt: 1 }, returnDocument: 'before' } as never,
        ) as unknown as StoredOutboxEvent | null;
        if (!previous) {
          result = null;
          return;
        }

        const attemptNumber = previous.attemptCount + 1;
        const startedAt = options.now ?? new Date();
        if (previous.currentAttemptId) {
          const abandoned = await this.attempts.updateOne(
            { attemptId: previous.currentAttemptId, outcome: 'STARTED' } as never,
            { $set: { outcome: 'ABANDONED', completedAt: startedAt, errorCode: null } } as never,
            { session },
          );
          if (abandoned.matchedCount !== 1) {
            throw new Error('SHARED_OUTBOX_PREVIOUS_ATTEMPT_STATE_MISMATCH');
          }
        }
        const attempt: DeliveryAttemptDocument = {
          attemptId,
          eventId: previous.eventId,
          operationId: previous.operationId,
          attemptNumber,
          kind: previous.status === 'PROCESSING' ? 'RECOVERY' : 'AUTOMATIC',
          outcome: 'STARTED',
          startedAt,
          completedAt: null,
          errorCode: null,
        };
        await this.attempts.insertOne(attempt as never, { session });
        const claimed = await this.collection.findOne(
          { eventId: previous.eventId, currentAttemptId: attemptId } as never,
          { session },
        ) as unknown as StoredOutboxEvent | null;
        if (!claimed) throw new Error('SHARED_OUTBOX_CLAIM_READBACK_FAILED');
        result = {
          event: claimed,
          leaseToken,
          leaseGeneration: claimed.leaseGeneration,
          attemptId,
        };
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  private leaseFilter(claim: OutboxClaim): Record<string, unknown> {
    return {
      eventId: claim.event.eventId,
      status: 'PROCESSING',
      leaseToken: claim.leaseToken,
      leaseGeneration: claim.leaseGeneration,
      currentAttemptId: claim.attemptId,
      $expr: { $gt: ['$leaseUntil', '$$NOW'] },
      ...(claim.event.tenantId ? { tenantId: claim.event.tenantId } : {}),
    };
  }

  private async finishClaim(
    claim: OutboxClaim,
    eventUpdate: Record<string, unknown>,
    attemptOutcome: 'SUCCEEDED' | 'FAILED',
    completedAt: Date,
    errorCode: string | null,
  ): Promise<boolean> {
    const session = await this.connection.startSession();
    try {
      let matched = false;
      await session.withTransaction(async () => {
        const result = await this.collection.updateOne(
          this.leaseFilter(claim) as never,
          { $set: eventUpdate } as never,
          { session },
        );
        if (result.matchedCount !== 1) {
          matched = false;
          return;
        }
        const attemptResult = await this.attempts.updateOne(
          { attemptId: claim.attemptId, eventId: claim.event.eventId, outcome: 'STARTED' } as never,
          { $set: { outcome: attemptOutcome, completedAt, errorCode } } as never,
          { session },
        );
        if (attemptResult.matchedCount !== 1) {
          throw new Error('SHARED_OUTBOX_ATTEMPT_COMPLETION_STATE_MISMATCH');
        }
        matched = true;
      });
      return matched;
    } finally {
      await session.endSession();
    }
  }

  async acknowledge(claim: OutboxClaim, publishedAt = new Date()): Promise<boolean> {
    if (!Number.isFinite(publishedAt.getTime())) throw new TypeError('A valid publication timestamp is required.');
    return this.finishClaim(
      claim,
      { status: 'PUBLISHED', publishedAt, leaseToken: null, leaseUntil: null, currentAttemptId: null, lastErrorCode: null },
      'SUCCEEDED',
      publishedAt,
      null,
    );
  }

  async reschedule(claim: OutboxClaim, options: { availableAt: Date; errorCode: string }): Promise<boolean> {
    if (!Number.isFinite(options.availableAt.getTime()) || !/^[A-Z0-9_.-]{1,100}$/.test(options.errorCode)) {
      throw new TypeError('A valid retry time and normalized error code are required.');
    }
    return this.finishClaim(
      claim,
      { status: 'PENDING', availableAt: options.availableAt, leaseToken: null, leaseUntil: null, currentAttemptId: null, lastErrorCode: options.errorCode },
      'FAILED',
      new Date(),
      options.errorCode,
    );
  }

  async markFailed(claim: OutboxClaim, errorCode: string): Promise<boolean> {
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode)) throw new TypeError('A normalized error code is required.');
    return this.finishClaim(
      claim,
      { status: 'FAILED', leaseToken: null, leaseUntil: null, currentAttemptId: null, lastErrorCode: errorCode },
      'FAILED',
      new Date(),
      errorCode,
    );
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
      const session = await this.connection.startSession();
      let removed = false;
      try {
        await session.withTransaction(async () => {
          removed = false;
          const result = await this.collection.deleteOne({
            ...filter,
            eventId: candidate.eventId,
            status: 'PUBLISHED',
            'retention.mode': 'TTL',
            'retention.legalHold': false,
            'retention.expiresAt': { $lte: now },
          } as never, { session });
          if (result.deletedCount === 1) {
            await this.attempts.deleteMany({ eventId: candidate.eventId } as never, { session });
            removed = true;
          }
        });
      } finally {
        await session.endSession();
      }
      if (removed) deleted++;
    }
    return deleted;
  }
}
