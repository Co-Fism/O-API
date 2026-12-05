import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import type { Redis } from 'ioredis';
import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { InboxConsumerPolicy } from '../Contracts/InboxConsumerPolicy.js';
import type { InboxEventEnvelope } from '../Persistence/InboxPersistencePort.js';
import { SharedMongoDomainEventInboxService } from '../Inbox/SharedMongoDomainEventInbox.service.js';
import { DomainEventSchemaRegistry, UnsupportedDomainEventVersionError } from '../Registry/DomainEventSchemaRegistry.js';
import type { MongoReliabilitySignalRecorder } from '../Persistence/MongoReliabilitySignalRecorder.js';

const QUARANTINE_SCRIPT = `
local quarantineId = redis.call(
  'XADD', KEYS[2], '*',
  'sourceStream', KEYS[1],
  'sourceEntryId', ARGV[2],
  'consumerName', ARGV[3],
  'errorCode', ARGV[4],
  'eventId', ARGV[5]
)
local acknowledged = redis.call('XACK', KEYS[1], ARGV[1], ARGV[2])
return { quarantineId, acknowledged }
`;

export class NonRetryableDomainEventConsumerError extends Error {
  constructor(readonly errorCode: string) {
    super(errorCode);
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode)) {
      throw new TypeError('A normalized non-retryable consumer error code is required.');
    }
    this.name = 'NonRetryableDomainEventConsumerError';
  }
}

export interface RedisStreamDomainEventConsumerOptions {
  consumerName: string;
  policy: InboxConsumerPolicy;
  supportedEventNames: readonly string[];
  streamKey?: string;
  groupName?: string;
  consumerId?: string;
  quarantineStreamKey?: string;
  batchSize?: number;
  concurrency?: number;
  blockMs?: number;
  claimIdleMs?: number;
  maxDeliveryAttempts?: number;
  reliabilityRecorder?: MongoReliabilitySignalRecorder;
}

export interface RedisStreamDomainEventHandler {
  /**
   * Apply MongoDB-local effects only, using the supplied transaction session.
   * External effects must be represented by a separate transactional outbox.
   */
  apply(event: DomainEventEnvelope, session: ClientSession): Promise<void>;
}

export interface RedisStreamDomainEventPollResult {
  claimed: number;
  read: number;
  processed: number;
  duplicates: number;
  quarantined: number;
  retrying: number;
  ignored: number;
}

type StreamEntry = {
  id: string;
  fields: Record<string, string>;
};

type RedisCallClient = Pick<Redis, 'call'>;

function parseEntries(value: unknown): StreamEntry[] {
  if (!Array.isArray(value)) return [];
  // ioredis' generic call() decoder flattens a single-stream XREADGROUP
  // reply to [stream, entries], while multi-stream replies are nested.
  const streams = typeof value[0] === 'string' && Array.isArray(value[1])
    ? [[value[0], value[1]]]
    : value;
  const result: StreamEntry[] = [];
  for (const stream of streams) {
    if (!Array.isArray(stream) || !Array.isArray(stream[1])) continue;
    for (const entry of stream[1]) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[1])) continue;
      const fields: Record<string, string> = {};
      for (let index = 0; index + 1 < entry[1].length; index += 2) {
        if (typeof entry[1][index] === 'string' && typeof entry[1][index + 1] === 'string') {
          fields[entry[1][index]] = entry[1][index + 1];
        }
      }
      result.push({ id: entry[0], fields });
    }
  }
  return result;
}

function parseClaimResult(value: unknown): { nextCursor: string; entries: StreamEntry[] } {
  if (!Array.isArray(value) || value.length < 2) return { nextCursor: '0-0', entries: [] };
  return {
    nextCursor: typeof value[0] === 'string' ? value[0] : '0-0',
    entries: parseEntries([[null, value[1]]]),
  };
}

function isIdentityConflict(error: unknown): boolean {
  return error instanceof Error && [
    'DOMAIN_EVENT_IDENTITY_CONFLICT',
    'SHARED_INBOX_RECEIPT_STATE_INVALID',
  ].includes(error.message);
}

export class RedisStreamDomainEventConsumer {
  private readonly streamKey: string;
  private readonly groupName: string;
  private readonly consumerId: string;
  private readonly quarantineStreamKey: string;
  private readonly batchSize: number;
  private readonly concurrency: number;
  private readonly blockMs: number;
  private readonly claimIdleMs: number;
  private readonly maxDeliveryAttempts: number;
  private readonly supportedEventNames: ReadonlySet<string>;
  private readonly reliabilityRecorder: MongoReliabilitySignalRecorder | undefined;
  private running = false;
  private claimCursor = '0-0';

  constructor(
    private readonly redis: RedisCallClient,
    private readonly inbox: SharedMongoDomainEventInboxService,
    private readonly schemas: DomainEventSchemaRegistry,
    private readonly handler: RedisStreamDomainEventHandler,
    options: RedisStreamDomainEventConsumerOptions,
  ) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(options.consumerName)) {
      throw new TypeError('A stable consumerName is required.');
    }
    if (!options.supportedEventNames.length || options.supportedEventNames.some(name => !name.trim())) {
      throw new TypeError('At least one explicit supported event name is required.');
    }

    this.streamKey = options.streamKey ?? 'oapi:domain-events:v1';
    this.groupName = options.groupName ?? options.consumerName;
    this.consumerId = options.consumerId ?? randomUUID();
    this.quarantineStreamKey = options.quarantineStreamKey ?? 'oapi:domain-events:quarantine:v1';
    this.batchSize = options.batchSize ?? 20;
    this.concurrency = options.concurrency ?? 4;
    this.blockMs = options.blockMs ?? 1000;
    this.claimIdleMs = options.claimIdleMs ?? 30_000;
    this.maxDeliveryAttempts = options.maxDeliveryAttempts ?? 8;
    this.supportedEventNames = new Set(options.supportedEventNames);
    this.reliabilityRecorder = options.reliabilityRecorder;

    const redisKeyPattern = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
    const groupPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/;
    if (!redisKeyPattern.test(this.streamKey) ||
        !redisKeyPattern.test(this.quarantineStreamKey) ||
        !groupPattern.test(this.groupName) ||
        !groupPattern.test(this.consumerId) ||
        this.streamKey === this.quarantineStreamKey ||
        !Number.isInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 500 ||
        !Number.isInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > this.batchSize ||
        !Number.isInteger(this.blockMs) || this.blockMs < 1 || this.blockMs > 30_000 ||
        !Number.isInteger(this.claimIdleMs) || this.claimIdleMs < 1000 ||
        !Number.isInteger(this.maxDeliveryAttempts) || this.maxDeliveryAttempts < 1 || this.maxDeliveryAttempts > 100) {
      throw new RangeError('Redis Stream consumer bounds or identifiers are invalid.');
    }

    // There is deliberately no fallback policy. Each logical consumer must
    // own an explicit retention, tenant, quota and capacity policy.
    this.inbox.registerConsumerPolicy(options.consumerName, options.policy);
    this.consumerName = options.consumerName;
  }

  private readonly consumerName: string;

  async ensureGroup(): Promise<void> {
    try {
      await this.redis.call('XGROUP', 'CREATE', this.streamKey, this.groupName, '0-0', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
    }
  }

  async pollOnce(): Promise<RedisStreamDomainEventPollResult> {
    if (this.running) {
      return { claimed: 0, read: 0, processed: 0, duplicates: 0, quarantined: 0, retrying: 0, ignored: 0 };
    }
    this.running = true;
    try {
      await this.ensureGroup();

      const claimedRaw = await this.redis.call(
        'XAUTOCLAIM', this.streamKey, this.groupName, this.consumerId,
        String(this.claimIdleMs), this.claimCursor, 'COUNT', String(this.batchSize),
      );
      const claimResult = parseClaimResult(claimedRaw);
      this.claimCursor = claimResult.nextCursor;
      const claimedEntries = claimResult.entries;
      const remaining = Math.max(0, this.batchSize - claimedEntries.length);
      const freshRaw = remaining > 0
        ? await this.redis.call(
          'XREADGROUP', 'GROUP', this.groupName, this.consumerId,
          'COUNT', String(remaining), 'BLOCK', String(this.blockMs),
          'STREAMS', this.streamKey, '>',
        )
        : [];
      const freshEntries = parseEntries(freshRaw);
      const entries = [...claimedEntries, ...freshEntries];
      const totals: RedisStreamDomainEventPollResult = {
        claimed: claimedEntries.length,
        read: freshEntries.length,
        processed: 0,
        duplicates: 0,
        quarantined: 0,
        retrying: 0,
        ignored: 0,
      };

      for (let offset = 0; offset < entries.length; offset += this.concurrency) {
        const chunk = entries.slice(offset, offset + this.concurrency);
        // Drain the complete chunk before propagating a failure. Promise.all
        // rejects early while sibling entries keep executing, which would
        // release the poll guard and permit an overlapping poll.
        const settled = await Promise.allSettled(chunk.map(entry => this.processEntry(entry)));
        const failure = settled.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        );
        for (const result of settled) {
          if (result.status === 'fulfilled') totals[result.value] += 1;
        }
        if (failure) throw failure.reason;
      }
      return totals;
    } finally {
      this.running = false;
    }
  }

  private async deliveryCount(entryId: string): Promise<number> {
    const pending = await this.redis.call(
      'XPENDING', this.streamKey, this.groupName, entryId, entryId, '1',
    );
    if (!Array.isArray(pending) || !Array.isArray(pending[0])) return 1;
    const count = Number(pending[0][3]);
    return Number.isSafeInteger(count) && count > 0 ? count : 1;
  }

  private async quarantine(entry: StreamEntry, errorCode: string, eventId = '', event?: DomainEventEnvelope): Promise<void> {
    // Persist the operational occurrence before Redis atomically writes the
    // payload-free quarantine pointer and acknowledges the source entry.
    // A recorder outage therefore leaves the source entry pending for retry.
    if (this.reliabilityRecorder) {
      await this.reliabilityRecorder.record({
        category: errorCode === 'EVENT_IDENTITY_CONFLICT' || errorCode === 'STREAM_EVENT_ID_MISMATCH' ? 'SECURITY' : 'CONSUMER',
        severity: errorCode === 'EVENT_IDENTITY_CONFLICT' ? 'CRITICAL' : 'ERROR',
        source: 'SharedEvent.RedisStreamConsumer',
        errorCode,
        ...(event ? { eventId: event.eventId, operationId: event.operationId, correlationId: event.correlationId, ...(event.tenantId ? { tenantId: event.tenantId } : {}) } : {}),
        subjectId: event?.eventId ?? (this.consumerName + ':' + entry.id),
        occurredAt: new Date(),
        details: { consumer: this.consumerName, streamEntry: entry.id },
      }, this.consumerName + ':' + entry.id + ':' + errorCode);
    }

    await this.redis.call(
      'EVAL', QUARANTINE_SCRIPT, '2',
      this.streamKey, this.quarantineStreamKey,
      this.groupName, entry.id, this.consumerName, errorCode, eventId,
    );
  }

  private async processEntry(entry: StreamEntry): Promise<'processed' | 'duplicates' | 'quarantined' | 'retrying' | 'ignored'> {
    const serialized = entry.fields.envelope;
    if (typeof serialized !== 'string' || serialized.length === 0) {
      await this.quarantine(entry, 'MISSING_EVENT_ENVELOPE');
      return 'quarantined';
    }

    let event: DomainEventEnvelope;
    try {
      const decoded: unknown = JSON.parse(serialized);
      event = this.schemas.parse(decoded);
      if (entry.fields.eventId !== event.eventId) {
        throw new NonRetryableDomainEventConsumerError('STREAM_EVENT_ID_MISMATCH');
      }
    } catch (error) {
      const errorCode = error instanceof NonRetryableDomainEventConsumerError
        ? error.errorCode
        : error instanceof UnsupportedDomainEventVersionError
          ? 'UNSUPPORTED_EVENT_SCHEMA_VERSION'
          : 'INVALID_OR_UNREGISTERED_EVENT';
      await this.quarantine(entry, errorCode);
      return 'quarantined';
    }

    if (!this.supportedEventNames.has(event.eventName)) {
      // Every consumer group sees the shared stream. Events outside this
      // consumer's explicit subscription are acknowledged without effects;
      // they are not poison messages and must not enter quarantine.
      await this.redis.call('XACK', this.streamKey, this.groupName, entry.id);
      return 'ignored';
    }

    let attempts: number;
    try {
      attempts = await this.deliveryCount(entry.id);
    } catch {
      return 'retrying';
    }

    let result: 'PROCESSED' | 'DUPLICATE';
    try {
      const inboxEvent: InboxEventEnvelope = {
        eventId: event.eventId,
        eventName: event.eventName,
        schemaVersion: event.schemaVersion,
        correlationId: event.correlationId,
        operationId: event.operationId,
        ...(event.tenantId ? { tenantId: event.tenantId } : {}),
        module: event.module,
        ...(event.causationId ? { causationId: event.causationId } : {}),
        occurredAt: event.occurredAt,
        payload: { ...event.payload },
      };
      result = await this.inbox.consume(
        this.consumerName,
        inboxEvent,
        session => this.handler.apply(event, session),
      );
    } catch (error) {
      if (error instanceof NonRetryableDomainEventConsumerError) {
        await this.quarantine(entry, error.errorCode, event.eventId);
        return 'quarantined';
      }
      if (isIdentityConflict(error)) {
        await this.quarantine(entry, 'EVENT_IDENTITY_CONFLICT', event.eventId, event);
        return 'quarantined';
      }
      if (attempts >= this.maxDeliveryAttempts) {
        await this.quarantine(entry, 'DELIVERY_ATTEMPTS_EXHAUSTED', event.eventId, event);
        return 'quarantined';
      }
      // Leave the entry in the PEL. XAUTOCLAIM recovers it after claimIdleMs.
      // No payload or raw exception is written to logs or quarantine metadata.
      return 'retrying';
    }

    // Keep ACK outside the Inbox failure handler. If MongoDB committed but
    // Redis ACK failed, redelivery must hit the same receipt and be classified
    // as DUPLICATE; it must never be quarantined as a failed business effect.
    try {
      await this.redis.call('XACK', this.streamKey, this.groupName, entry.id);
    } catch {
      return 'retrying';
    }
    return result === 'DUPLICATE' ? 'duplicates' : 'processed';
  }
}
