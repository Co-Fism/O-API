import { createHash } from 'node:crypto';
import type { ClientSession, Connection } from 'mongoose';
import { InboxConsumerCutoverGate } from './InboxConsumerCutoverGate.js';
import { JsonValueSchema } from '../Contracts/JsonValue.js';
import { InboxConsumerPolicySchema, type InboxConsumerPolicy } from '../Contracts/InboxConsumerPolicy.js';
import type {
  InboxConsumeResult,
  InboxEventEnvelope,
  InboxPersistencePort,
} from './InboxPersistencePort.js';

const RECEIPTS = 'shared_domain_event_inbox';
const ADMISSION = 'shared_domain_event_inbox_admission';
const CAPACITY = 'shared_domain_event_inbox_capacity';

type StoredReceipt = {
  consumerName: string;
  eventId: string;
  eventName: string;
  schemaVersion: number;
  tenantId: string | null;
  fingerprint: string;
  fingerprintVersion: 1;
  status: 'PROCESSING' | 'PROCESSED';
  receivedAt: Date;
  processedAt?: Date;
  policyId: string;
  policyVersion: number;
  retentionMode: 'TTL' | 'PERMANENT';
  expiresAt?: Date;
};

type CapacityCounter = { consumerName: string; scopeKey: string; count: number };

type AdmissionBucket = {
  consumerName: string;
  scopeKey: string;
  windowStart: Date;
  count: number;
  expiresAt: Date;
};

export class InboxStorageCapacityError extends Error {
  readonly code = 'INBOX_STORAGE_CAPACITY_EXCEEDED';
  constructor(readonly scope: 'CONSUMER' | 'TENANT') {
    super('INBOX_STORAGE_CAPACITY_EXCEEDED');
    this.name = 'InboxStorageCapacityError';
  }
}

export class InboxAdmissionLimitError extends Error {
  readonly code = 'INBOX_ADMISSION_LIMIT_EXCEEDED';
  constructor(readonly scope: 'CONSUMER' | 'TENANT') {
    super('INBOX_ADMISSION_LIMIT_EXCEEDED');
    this.name = 'InboxAdmissionLimitError';
  }
}

function canonicalJson(value: unknown, maxBytes: number): string {
  const chunks: string[] = [];
  const ancestors = new Set<object>();
  let bytes = 0;
  const append = (part: string): void => {
    bytes += Buffer.byteLength(part, 'utf8');
    if (bytes > maxBytes) throw new TypeError('INBOX_ENVELOPE_TOO_LARGE');
    chunks.push(part);
  };
  const write = (current: unknown, depth: number): void => {
    if (depth > 16) throw new TypeError('INBOX_ENVELOPE_NESTING_TOO_DEEP');
    if (current === null) { append('null'); return; }
    if (typeof current === 'string') {
      if (current.length > 4096) throw new TypeError('Inbox event string exceeds the supported limit.');
      append(JSON.stringify(current)); return;
    }
    if (typeof current === 'boolean') { append(current ? 'true' : 'false'); return; }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) throw new TypeError('Inbox event contains a non-finite number.');
      append(JSON.stringify(current)); return;
    }
    if (Array.isArray(current)) {
      if (current.length > 100) throw new TypeError('Inbox event array exceeds the supported item limit.');
      if (ancestors.has(current)) throw new TypeError('Inbox event cannot contain cyclic values.');
      ancestors.add(current);
      append('[');
      current.forEach((item, index) => {
        if (index > 0) append(',');
        write(item, depth + 1);
      });
      append(']');
      ancestors.delete(current);
      return;
    }
    if (typeof current === 'object') {
      const prototype = Object.getPrototypeOf(current);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('Inbox event must contain plain JSON objects only.');
      }
      if (ancestors.has(current)) throw new TypeError('Inbox event cannot contain cyclic values.');
      const record = current as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      if (keys.length > 100) throw new TypeError('Inbox event object exceeds the supported property limit.');
      ancestors.add(current);
      append('{');
      keys.forEach((key, index) => {
        if (key.length > 128 || record[key] === undefined) {
          throw new TypeError('Inbox event contains an invalid object key or undefined value.');
        }
        if (index > 0) append(',');
        append(JSON.stringify(key) + ':');
        write(record[key], depth + 1);
      });
      append('}');
      ancestors.delete(current);
      return;
    }
    throw new TypeError('Inbox event must contain JSON-compatible values only.');
  };
  write(value, 0);
  return chunks.join('');
}

function validateConsumerAndEvent(consumerName: string, event: InboxEventEnvelope): void {
  const allowedFields = new Set(['eventId', 'eventName', 'schemaVersion', 'correlationId', 'operationId', 'tenantId', 'module', 'causationId', 'occurredAt', 'payload']);
  if (Object.keys(event).some(key => !allowedFields.has(key))) {
    throw new TypeError('Inbox event contains unsupported envelope fields.');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(consumerName)) {
    throw new TypeError('consumerName must be a stable 3-128 character identifier.');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId)) {
    throw new TypeError('eventId must be a UUID.');
  }
  if (!/^[A-Za-z][A-Za-z0-9_.-]{1,159}$/.test(event.eventName)) {
    throw new TypeError('eventName must be a stable 2-160 character identifier.');
  }
  if (!Number.isSafeInteger(event.schemaVersion) || event.schemaVersion < 1 || event.schemaVersion > 2_147_483_647) {
    throw new TypeError('schemaVersion must be a positive supported integer.');
  }
  if (event.operationId !== undefined &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.operationId)) {
    throw new TypeError('operationId must be a UUID.');
  }
  if (event.occurredAt !== undefined &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(event.occurredAt) ||
       !Number.isFinite(Date.parse(event.occurredAt)))) {
    throw new TypeError('occurredAt must be a valid ISO-8601 timestamp with timezone.');
  }
  if (event.module !== undefined && !/^[A-Za-z][A-Za-z0-9_-]{1,79}$/.test(event.module)) {
    throw new TypeError('module is invalid.');
  }
  for (const [name, value, max] of [
    ['correlationId', event.correlationId, 128],
    ['operationId', event.operationId, 128],
    ['tenantId', event.tenantId, 128],
    ['module', event.module, 80],
    ['causationId', event.causationId, 128],
    ['occurredAt', event.occurredAt, 40],
  ] as const) {
    if (value !== undefined && value !== null &&
        (typeof value !== 'string' || value.trim().length === 0 || value.length > max)) {
      throw new TypeError(name + ' is invalid.');
    }
  }
}

function eventFingerprint(event: InboxEventEnvelope, maxBytes: number): { fingerprint: string; canonical: string } {
  const payload = event.payload === undefined ? null : event.payload;
  if (event.payload !== undefined && (payload === null || typeof payload !== 'object' || Array.isArray(payload))) {
    throw new TypeError('Inbox event payload must be a JSON object.');
  }
  const immutableIdentity = {
    eventId: event.eventId,
    eventName: event.eventName,
    schemaVersion: event.schemaVersion,
    correlationId: event.correlationId ?? null,
    operationId: event.operationId ?? null,
    tenantId: event.tenantId ?? null,
    module: event.module ?? null,
    causationId: event.causationId ?? null,
    occurredAt: event.occurredAt ?? null,
    payload,
  };
  const canonical = canonicalJson(immutableIdentity, maxBytes);
  if (payload !== null) JsonValueSchema.parse(payload);
  return {
    canonical,
    fingerprint: createHash('sha256').update(canonical, 'utf8').digest('hex'),
  };
}

function isInboxReceiptConflict(error: unknown): boolean {
  const candidates = [error, (error as { cause?: unknown } | null)?.cause]
    .filter((candidate): candidate is { code?: number; keyPattern?: Record<string, number>; message?: string } =>
      Boolean(candidate && typeof candidate === 'object'));
  return candidates.some(candidate =>
    candidate.code === 11000 && (
      (candidate.keyPattern?.consumerName === 1 && candidate.keyPattern?.eventId === 1) ||
      candidate.message?.includes('uniq_shared_inbox_consumer_event') === true
    ));
}

export class MongoDomainEventInboxStore implements InboxPersistencePort {
  private readonly receipts;
  private readonly admission;
  private readonly capacity;
  readonly cutoverGate: InboxConsumerCutoverGate;

  constructor(private readonly connection: Connection) {
    this.cutoverGate = new InboxConsumerCutoverGate(connection);
    this.receipts = connection.collection<StoredReceipt>(RECEIPTS);
    this.admission = connection.collection<AdmissionBucket>(ADMISSION);
    this.capacity = connection.collection<CapacityCounter>(CAPACITY);
  }

  async ensureIndexes(): Promise<void> {
    await this.cutoverGate.ensureIndexes();
    await this.receipts.createIndex(
      { consumerName: 1, eventId: 1 },
      { unique: true, name: 'uniq_shared_inbox_consumer_event' },
    );
    await this.receipts.createIndex(
      { expiresAt: 1 },
      { name: 'shared_inbox_retention_due_idx', partialFilterExpression: { retentionMode: 'TTL', status: 'PROCESSED' } },
    );
    await this.admission.createIndex(
      { consumerName: 1, scopeKey: 1, windowStart: 1 },
      { unique: true, name: 'uniq_shared_inbox_admission_window' },
    );
    await this.capacity.createIndex(
      { consumerName: 1, scopeKey: 1 },
      { unique: true, name: 'uniq_shared_inbox_capacity_scope' },
    );
    await this.admission.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: 'shared_inbox_admission_ttl_idx' },
    );
  }

  async consume(
    consumerName: string,
    event: InboxEventEnvelope,
    policy: InboxConsumerPolicy,
    applyLocalEffects: (session: ClientSession) => Promise<void>,
  ): Promise<InboxConsumeResult> {
    validateConsumerAndEvent(consumerName, event);
    policy = InboxConsumerPolicySchema.parse(policy);
    if (policy.requireTenantId && !event.tenantId) {
      throw new TypeError('INBOX_TENANT_ID_REQUIRED');
    }
    const identity = eventFingerprint(event, policy.maxEnvelopeBytes);

    const tenantId = event.tenantId ?? null;

    try {
      await this.connection.transaction(async session => {
        await this.cutoverGate.assertMode(session, consumerName, 'SHARED');
        const receipt: StoredReceipt = {
          consumerName,
          eventId: event.eventId,
          eventName: event.eventName,
          schemaVersion: event.schemaVersion,
          tenantId,
          fingerprint: identity.fingerprint,
          fingerprintVersion: 1,
          status: 'PROCESSING',
          receivedAt: new Date(0),
          policyId: policy.policyId,
          policyVersion: policy.policyVersion,
          retentionMode: policy.retention.mode,
        };
        await this.receipts.insertOne(receipt, { session });
        await this.receipts.updateOne(
          { consumerName, eventId: event.eventId, fingerprint: identity.fingerprint, status: 'PROCESSING' },
          [{
            $set: {
              receivedAt: '$$NOW',
              ...(policy.retention.mode === 'TTL' ? {
                expiresAt: { $dateAdd: { startDate: '$$NOW', unit: 'second', amount: policy.retention.ttlSeconds } },
              } : {}),
            },
          }],
          { session },
        );
        const clockReceipt = await this.receipts.findOne(
          { consumerName, eventId: event.eventId, fingerprint: identity.fingerprint },
          { session },
        );
        if (!clockReceipt?.receivedAt) throw new Error('SHARED_INBOX_SERVER_CLOCK_UNAVAILABLE');
        const serverNow = clockReceipt.receivedAt;
        if (policy.retention.mode === 'TTL') {
          if (!event.occurredAt) throw new TypeError('INBOX_TTL_REQUIRES_OCCURRED_AT');
          const eventAgeMs = serverNow.getTime() - Date.parse(event.occurredAt);
          if (eventAgeMs > policy.retention.maxRedeliveryWindowSeconds * 1000 || eventAgeMs < -60_000) {
            throw new TypeError('INBOX_EVENT_OUTSIDE_REDELIVERY_WINDOW');
          }
        }
        const windowMs = policy.admissionWindowSeconds * 1000;
        const windowStart = new Date(Math.floor(serverNow.getTime() / windowMs) * windowMs);
        const bucketExpiresAt = new Date(windowStart.getTime() + windowMs * 2);

        await this.chargeCapacity(consumerName, 'GLOBAL', policy.maxStoredReceipts, 'CONSUMER', session);
        if (tenantId !== null) {
          await this.chargeCapacity(
            consumerName, 'TENANT:' + tenantId,
            policy.maxStoredReceiptsPerTenant, 'TENANT', session,
          );
        }

        await this.chargeAdmission(
          consumerName, 'GLOBAL', windowStart, bucketExpiresAt,
          policy.maxEventsPerWindow, 'CONSUMER', session,
        );
        if (tenantId !== null) {
          await this.chargeAdmission(
            consumerName, 'TENANT:' + tenantId, windowStart, bucketExpiresAt,
            policy.maxEventsPerTenantWindow, 'TENANT', session,
          );
        }

        await applyLocalEffects(session);

        const acknowledged = await this.receipts.updateOne(
          { consumerName, eventId: event.eventId, fingerprint: identity.fingerprint, status: 'PROCESSING' },
          [{ $set: { status: 'PROCESSED', processedAt: '$$NOW' } }],
          { session },
        );
        if (acknowledged.matchedCount !== 1) {
          throw new Error('SHARED_DOMAIN_EVENT_INBOX_ACKNOWLEDGEMENT_FAILED');
        }
      });
      return 'PROCESSED';
    } catch (error) {
      if (!isInboxReceiptConflict(error)) throw error;
      const receipt = await this.receipts.findOne({ consumerName, eventId: event.eventId });
      if (!receipt) throw error;
      if (receipt.status !== 'PROCESSED') {
        throw new Error('SHARED_INBOX_RECEIPT_STATE_INVALID');
      }
      if (
        receipt.fingerprintVersion !== 1 || receipt.fingerprint !== identity.fingerprint ||
        receipt.eventName !== event.eventName ||
        receipt.schemaVersion !== event.schemaVersion ||
        receipt.tenantId !== tenantId
      ) {
        throw new Error('DOMAIN_EVENT_IDENTITY_CONFLICT');
      }
      return 'DUPLICATE';
    }
  }

  async purgeExpiredProcessed(options: { limit?: number; consumerName?: string } = {}): Promise<number> {
    const limit = options.limit ?? 500;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      throw new TypeError('A limit between 1 and 5000 is required.');
    }
    if (options.consumerName !== undefined &&
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(options.consumerName)) {
      throw new TypeError('consumerName is invalid.');
    }
    const filter = {
      status: 'PROCESSED',
      retentionMode: 'TTL',
      expiresAt: { $lte: new Date() },
      ...(options.consumerName ? { consumerName: options.consumerName } : {}),
    };
    const safeDeleteFilter = {
      status: 'PROCESSED',
      retentionMode: 'TTL',
      $expr: { $lte: ['$expiresAt', '$$NOW'] },
      ...(options.consumerName ? { consumerName: options.consumerName } : {}),
    };
    const candidates = await this.receipts.find(filter as never)
      .project({ consumerName: 1, eventId: 1, tenantId: 1 })
      .limit(limit)
      .toArray();
    let deleted = 0;
    for (const candidate of candidates) {
      const session = await this.connection.startSession();
      let removed = false;
      try {
        await session.withTransaction(async () => {
          removed = false;
          const result = await this.receipts.deleteOne({
            ...safeDeleteFilter,
            consumerName: candidate.consumerName,
            eventId: candidate.eventId,
          } as never, { session });
          if (result.deletedCount === 1) {
            await this.decrementCapacity(candidate.consumerName, 'GLOBAL', false, session);
            if (candidate.tenantId) {
              await this.decrementCapacity(candidate.consumerName, 'TENANT:' + candidate.tenantId, true, session);
            }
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

  private async chargeCapacity(
    consumerName: string,
    scopeKey: string,
    limit: number,
    scope: 'CONSUMER' | 'TENANT',
    session: ClientSession,
  ): Promise<void> {
    const key = { consumerName, scopeKey };
    await this.capacity.updateOne(key, { $inc: { count: 1 } }, { upsert: true, session });
    const counter = await this.capacity.findOne(key, { session });
    if (!counter || counter.count > limit) throw new InboxStorageCapacityError(scope);
  }

  private async decrementCapacity(
    consumerName: string,
    scopeKey: string,
    removeWhenZero: boolean,
    session: ClientSession,
  ): Promise<void> {
    const key = { consumerName, scopeKey };
    const updated = await this.capacity.updateOne(key, { $inc: { count: -1 } }, { session });
    if (updated.matchedCount !== 1) throw new Error('SHARED_INBOX_CAPACITY_COUNTER_MISSING');
    const counter = await this.capacity.findOne(key, { session });
    if (!counter || counter.count < 0) throw new Error('SHARED_INBOX_CAPACITY_COUNTER_CORRUPT');
    if (removeWhenZero && counter.count === 0) {
      await this.capacity.deleteOne(key, { session });
    }
  }

  private async chargeAdmission(
    consumerName: string,
    scopeKey: string,
    windowStart: Date,
    expiresAt: Date,
    limit: number,
    scope: 'CONSUMER' | 'TENANT',
    session: ClientSession,
  ): Promise<void> {
    const key = { consumerName, scopeKey, windowStart };
    await this.admission.updateOne(
      key,
      { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
      { upsert: true, session },
    );
    const bucket = await this.admission.findOne(key, { session });
    if (!bucket || bucket.count > limit) throw new InboxAdmissionLimitError(scope);
  }
}
