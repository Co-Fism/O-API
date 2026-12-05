import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Connection } from 'mongoose';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ReliabilitySignal } from '../Contracts/ReliabilitySignal.js';

export type ReliabilityAlertSeverity = 'ERROR' | 'CRITICAL';

export interface ReliabilityAlertMessage {
  alertId: string;
  incidentKey: string;
  tenantId?: string;
  category: ReliabilitySignal['category'];
  severity: ReliabilityAlertSeverity;
  source: string;
  errorCode: string;
  incidentRevision: number;
  occurredAt: Date;
}

export interface ReliabilityAlertClaim extends ReliabilityAlertMessage {
  leaseToken: string;
  fence: number;
  attempts: number;
  workerId: string;
}

export interface ReliabilityAlertOutboxOptions {
  leaseMs?: number;
  maxAttempts?: number;
}

const MAX_ACTIVE_ALERTS = 100_000;

type AlertStatus = 'PENDING' | 'PROCESSING' | 'PUBLISHED' | 'DEAD';
type StoredAlert = ReliabilityAlertMessage & {
  _id?: unknown;
  status: AlertStatus;
  attempts: number;
  fence: number;
  availableAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  workerId: string | null;
  lastErrorCode: string | null;
  publishedAt: Date | null;
  createdAt: Date;
};

function validWorkerId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(value);
}

/**
 * Durable at-least-once alert delivery queue. Enqueue is transaction-bound;
 * claims are lease/fencing protected. A downstream sender must deduplicate by
 * alertId because a successful send followed by a lost completion can replay.
 */
@Injectable()
export class MongoReliabilityAlertOutbox {
  private readonly collection: ReturnType<Connection['collection']>;
  private readonly capacity: ReturnType<Connection['collection']>;
  private readonly connection: Connection;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;

  constructor(@InjectConnection() connection: Connection, options: ReliabilityAlertOutboxOptions = {}) {
    this.connection = connection;
    this.collection = connection.collection('shared_reliability_alert_outbox');
    this.capacity = connection.collection('shared_reliability_alert_capacity');
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 12;
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1_000 || this.leaseMs > 300_000 ||
        !Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 100) {
      throw new TypeError('RELIABILITY_ALERT_OUTBOX_OPTIONS_INVALID');
    }
  }

  async ensureIndexes(): Promise<void> {
    const activeCount = await this.collection.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } });
    await this.capacity.updateOne({ _id: 'global' } as never, { $setOnInsert: { activeCount, maximum: MAX_ACTIVE_ALERTS } } as never, { upsert: true });
    await this.collection.createIndex({ alertId: 1 }, { unique: true, name: 'uniq_shared_reliability_alert_id' });
    await this.collection.createIndex(
      { status: 1, availableAt: 1, createdAt: 1 },
      { name: 'shared_reliability_alert_pending_idx' },
    );
    await this.collection.createIndex(
      { status: 1, leaseUntil: 1, createdAt: 1 },
      { name: 'shared_reliability_alert_lease_idx' },
    );
    await this.collection.createIndex(
      { tenantId: 1, status: 1, createdAt: -1 },
      { name: 'shared_reliability_alert_tenant_idx', sparse: true },
    );
  }

  async enqueue(message: ReliabilityAlertMessage, session: ClientSession): Promise<void> {
    if (!session || !session.inTransaction()) {
      throw new Error('RELIABILITY_ALERT_ENQUEUE_REQUIRES_ACTIVE_TRANSACTION');
    }
    if (!/^[a-f0-9]{64}$/.test(message.incidentKey) ||
        !/^[a-f0-9]{64}$/.test(message.alertId) ||
        !Number.isSafeInteger(message.incidentRevision) || message.incidentRevision < 1 ||
        !['ERROR', 'CRITICAL'].includes(message.severity) ||
        !['DELIVERY', 'CONSUMER', 'AUDIT_INTEGRITY', 'SECURITY', 'CAPACITY', 'RETENTION', 'WORKER', 'INFRASTRUCTURE'].includes(message.category) ||
        !/^[A-Za-z][A-Za-z0-9._:-]{1,127}$/.test(message.source) ||
        !/^[A-Z0-9_.-]{1,100}$/.test(message.errorCode) ||
        (message.tenantId !== undefined && (typeof message.tenantId !== 'string' || !message.tenantId || message.tenantId.length > 128)) ||
        !(message.occurredAt instanceof Date) || !Number.isFinite(message.occurredAt.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_MESSAGE_INVALID');
    }
    const contentHash = createHash('sha256').update(JSON.stringify({
      ...message,
      occurredAt: message.occurredAt.toISOString(),
    })).digest('hex');
    const existing = await this.collection.findOne({ alertId: message.alertId }, { session }) as unknown as (StoredAlert & { contentHash: string }) | null;
    if (existing) {
      if (existing.contentHash !== contentHash) throw new Error('SHARED_RELIABILITY_ALERT_IDENTITY_CONFLICT');
      return;
    }
    const reserved = await this.capacity.updateOne(
      { _id: 'global', activeCount: { $lt: MAX_ACTIVE_ALERTS } } as never,
      { $inc: { activeCount: 1 } } as never,
      { session },
    );
    if (reserved.matchedCount !== 1) throw new Error('SHARED_RELIABILITY_ALERT_OUTBOX_CAPACITY_EXCEEDED');
    await this.collection.insertOne({
      ...message,
      contentHash,
      status: 'PENDING',
      attempts: 0,
      fence: 0,
      availableAt: message.occurredAt,
      leaseUntil: null,
      leaseToken: null,
      workerId: null,
      lastErrorCode: null,
      publishedAt: null,
      createdAt: new Date(),
    } as never, { session });
  }

  async claimNext(workerId: string, now = new Date()): Promise<ReliabilityAlertClaim | null> {
    if (!validWorkerId(workerId) || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_CLAIM_INPUT_INVALID');
    }
    const leaseToken = randomUUID();
    const session = await this.connection.startSession();
    try {
      let claim: ReliabilityAlertClaim | null = null;
      await session.withTransaction(async () => {
        const exhausted = await this.collection.updateMany({
          status: 'PROCESSING',
          leaseUntil: { $lte: now },
          attempts: { $gte: this.maxAttempts },
        } as never, {
          $set: { status: 'DEAD', leaseUntil: null, leaseToken: null, workerId: null, lastErrorCode: 'DELIVERY_LEASE_EXHAUSTED' },
        } as never, { session });
        if (exhausted.modifiedCount > 0) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gte: exhausted.modifiedCount } } as never,
            { $inc: { activeCount: -exhausted.modifiedCount } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('RELIABILITY_ALERT_CAPACITY_COUNTER_CORRUPT');
        }
        const candidate = await this.collection.findOne({
          attempts: { $lt: this.maxAttempts },
          $or: [
            { status: 'PENDING', availableAt: { $lte: now } },
            { status: 'PROCESSING', leaseUntil: { $lte: now } },
          ],
        }, { projection: { _id: 1 }, sort: { availableAt: 1, createdAt: 1 }, session }) as unknown as { _id: unknown } | null;
        if (!candidate) return;
        const leaseUntil = new Date(now.getTime() + this.leaseMs);
        const update = await this.collection.updateOne({
          _id: candidate._id,
          attempts: { $lt: this.maxAttempts },
          $or: [
            { status: 'PENDING', availableAt: { $lte: now } },
            { status: 'PROCESSING', leaseUntil: { $lte: now } },
          ],
        } as never, {
          $set: { status: 'PROCESSING', leaseToken, leaseUntil, workerId },
          $inc: { attempts: 1, fence: 1 },
        } as never, { session });
        if (update.matchedCount !== 1) return;
        const row = await this.collection.findOne({ _id: candidate._id, leaseToken } as never, { session }) as unknown as StoredAlert | null;
        if (!row) return;
        claim = {
          alertId: row.alertId,
          incidentKey: row.incidentKey,
          ...(row.tenantId ? { tenantId: row.tenantId } : {}),
          category: row.category,
          severity: row.severity,
          source: row.source,
          errorCode: row.errorCode,
          incidentRevision: row.incidentRevision,
          occurredAt: row.occurredAt,
          leaseToken,
          fence: row.fence,
          attempts: row.attempts,
          workerId,
        };
      });
      return claim;
    } finally {
      await session.endSession();
    }
  }

  async markPublished(claim: ReliabilityAlertClaim, publishedAt = new Date()): Promise<boolean> {
    if (!(publishedAt instanceof Date) || !Number.isFinite(publishedAt.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_PUBLISHED_TIMESTAMP_INVALID');
    }
    const session = await this.connection.startSession();
    try {
      let matched = false;
      await session.withTransaction(async () => {
        const result = await this.collection.updateOne({
          alertId: claim.alertId,
          status: 'PROCESSING',
          leaseToken: claim.leaseToken,
          fence: claim.fence,
          workerId: claim.workerId,
        } as never, {
          $set: { status: 'PUBLISHED', publishedAt, leaseUntil: null, leaseToken: null, workerId: null },
          $unset: { lastErrorCode: '' },
        } as never, { session });
        matched = result.matchedCount === 1;
        if (matched) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gt: 0 } } as never,
            { $inc: { activeCount: -1 } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('RELIABILITY_ALERT_CAPACITY_COUNTER_CORRUPT');
        }
      });
      return matched;
    } finally {
      await session.endSession();
    }
  }

  async markFailed(
    claim: ReliabilityAlertClaim,
    errorCode: string,
    retryAt: Date,
  ): Promise<'RETRY' | 'DEAD' | 'STALE'> {
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode) || !(retryAt instanceof Date) || !Number.isFinite(retryAt.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_FAILURE_INPUT_INVALID');
    }
    const dead = claim.attempts >= this.maxAttempts;
    const session = await this.connection.startSession();
    try {
      let outcome: 'RETRY' | 'DEAD' | 'STALE' = 'STALE';
      await session.withTransaction(async () => {
        const result = await this.collection.updateOne({
          alertId: claim.alertId,
          status: 'PROCESSING',
          leaseToken: claim.leaseToken,
          fence: claim.fence,
          workerId: claim.workerId,
        } as never, {
          $set: {
            status: dead ? 'DEAD' : 'PENDING',
            availableAt: retryAt,
            leaseUntil: null,
            leaseToken: null,
            workerId: null,
            lastErrorCode: errorCode,
          },
        } as never, { session });
        if (result.matchedCount !== 1) return;
        if (dead) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gt: 0 } } as never,
            { $inc: { activeCount: -1 } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('RELIABILITY_ALERT_CAPACITY_COUNTER_CORRUPT');
          outcome = 'DEAD';
        } else {
          outcome = 'RETRY';
        }
      });
      return outcome;
    } finally {
      await session.endSession();
    }
  }

  async countByStatus(): Promise<Record<AlertStatus, number>> {
    const statuses: AlertStatus[] = ['PENDING', 'PROCESSING', 'PUBLISHED', 'DEAD'];
    const counts = await Promise.all(statuses.map(status => this.collection.countDocuments({ status })));
    return Object.fromEntries(statuses.map((status, index) => [status, counts[index] ?? 0])) as Record<AlertStatus, number>;
  }

  async getOperationalStatus(): Promise<{ counts: Record<AlertStatus, number>; activeCount: number; maximum: number; actualActive: number; capacityConsistent: boolean }> {
    const [counts, ledger] = await Promise.all([
      this.countByStatus(),
      this.capacity.findOne({ _id: 'global' } as never) as Promise<{ activeCount: number; maximum: number } | null>,
    ]);
    const actualActive = counts.PENDING + counts.PROCESSING;
    const activeCount = ledger?.activeCount ?? -1;
    const maximum = ledger?.maximum ?? -1;
    return {
      counts, activeCount, maximum, actualActive,
      capacityConsistent: Boolean(ledger) && activeCount === actualActive &&
        maximum === MAX_ACTIVE_ALERTS && activeCount >= 0 && activeCount <= maximum,
    };
  }
}
