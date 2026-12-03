import { createHash } from 'node:crypto';
import type { ClientSession, Connection } from 'mongoose';
import { JsonValueSchema } from '../Contracts/JsonValue.js';
import { InboxConsumerPolicySchema, type InboxConsumerPolicy } from '../Contracts/InboxConsumerPolicy.js';
import type {
  InboxConsumeResult,
  InboxEventEnvelope,
  InboxPersistencePort,
} from './InboxPersistencePort.js';

const RECEIPTS = 'shared_domain_event_inbox';
const ADMISSION = 'shared_domain_event_inbox_admission';

type StoredReceipt = {
  consumerName: string;
  eventId: string;
  eventName: string;
  schemaVersion: number;
  tenantId: string | null;
  fingerprint: string;
  status: 'PROCESSING' | 'PROCESSED';
  receivedAt: Date;
  processedAt: Date;
  policyId: string;
  policyVersion: number;
  retentionMode: 'TTL' | 'PERMANENT';
  expiresAt?: Date;
};

type AdmissionBucket = {
  consumerName: string;
  scopeKey: string;
  windowStart: Date;
  count: number;
  expiresAt: Date;
};

export class InboxAdmissionLimitError extends Error {
  readonly code = 'INBOX_ADMISSION_LIMIT_EXCEEDED';
  constructor(readonly scope: 'CONSUMER' | 'TENANT') {
    super('INBOX_ADMISSION_LIMIT_EXCEEDED');
    this.name = 'InboxAdmissionLimitError';
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Inbox event contains a non-finite number.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Inbox event must contain plain JSON objects only.');
    }
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return '{' + keys.map(key => {
      if (record[key] === undefined) throw new TypeError('Inbox event cannot contain undefined values.');
      return JSON.stringify(key) + ':' + canonicalJson(record[key]);
    }).join(',') + '}';
  }
  throw new TypeError('Inbox event must contain JSON-compatible values only.');
}

function validateConsumerAndEvent(consumerName: string, event: InboxEventEnvelope): void {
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

function eventFingerprint(event: InboxEventEnvelope): { fingerprint: string; canonical: string } {
  const payload = event.payload === undefined ? null : JsonValueSchema.parse(event.payload);
  if (payload !== null && (typeof payload !== 'object' || Array.isArray(payload))) {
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
  const canonical = canonicalJson(immutableIdentity);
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

  constructor(private readonly connection: Connection) {
    this.receipts = connection.collection<StoredReceipt>(RECEIPTS);
    this.admission = connection.collection<AdmissionBucket>(ADMISSION);
  }

  async ensureIndexes(): Promise<void> {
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
    const identity = eventFingerprint(event);
    if (Buffer.byteLength(identity.canonical, 'utf8') > policy.maxEnvelopeBytes) {
      throw new TypeError('INBOX_ENVELOPE_TOO_LARGE');
    }

    const now = new Date();
    const windowMs = policy.admissionWindowSeconds * 1000;
    const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
    const bucketExpiresAt = new Date(windowStart.getTime() + windowMs * 2);
    const tenantId = event.tenantId ?? null;
    const expiresAt = policy.retention.mode === 'TTL'
      ? new Date(now.getTime() + policy.retention.ttlSeconds * 1000)
      : undefined;

    try {
      await this.connection.transaction(async session => {
        const receipt: StoredReceipt = {
          consumerName,
          eventId: event.eventId,
          eventName: event.eventName,
          schemaVersion: event.schemaVersion,
          tenantId,
          fingerprint: identity.fingerprint,
          status: 'PROCESSING',
          receivedAt: now,
          processedAt: now,
          policyId: policy.policyId,
          policyVersion: policy.policyVersion,
          retentionMode: policy.retention.mode,
          ...(expiresAt ? { expiresAt } : {}),
        };
        await this.receipts.insertOne(receipt, { session });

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
          { $set: { status: 'PROCESSED', processedAt: new Date() } },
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
      if (
        receipt.fingerprint !== identity.fingerprint ||
        receipt.eventName !== event.eventName ||
        receipt.schemaVersion !== event.schemaVersion ||
        receipt.tenantId !== tenantId
      ) {
        throw new Error('DOMAIN_EVENT_IDENTITY_CONFLICT');
      }
      return 'DUPLICATE';
    }
  }

  async purgeExpiredProcessed(options: { now?: Date; limit?: number; consumerName?: string } = {}): Promise<number> {
    const now = options.now ?? new Date();
    const limit = options.limit ?? 500;
    if (!Number.isFinite(now.getTime()) || !Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
      throw new TypeError('A valid purge time and a limit between 1 and 5000 are required.');
    }
    if (options.consumerName !== undefined &&
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(options.consumerName)) {
      throw new TypeError('consumerName is invalid.');
    }
    const filter = {
      status: 'PROCESSED',
      retentionMode: 'TTL',
      expiresAt: { $lte: now },
      ...(options.consumerName ? { consumerName: options.consumerName } : {}),
    };
    const candidates = await this.receipts.find(filter).project({ consumerName: 1, eventId: 1 }).limit(limit).toArray();
    if (candidates.length === 0) return 0;
    const result = await this.receipts.bulkWrite(candidates.map(candidate => ({
      deleteOne: { filter: { ...filter, consumerName: candidate.consumerName, eventId: candidate.eventId } },
    })), { ordered: false });
    return result.deletedCount;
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
