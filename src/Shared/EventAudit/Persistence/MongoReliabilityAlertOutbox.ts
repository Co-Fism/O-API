import { createHash, randomUUID } from 'node:crypto';
import type { ClientSession, Connection } from 'mongoose';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';

export type ReliabilityAlertSeverity = 'ERROR' | 'CRITICAL';

export interface ReliabilityAlertMessage {
  alertId: string;
  incidentKey: string;
  tenantId?: string;
  category: string;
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
  private readonly leaseMs: number;
  private readonly maxAttempts: number;

  constructor(@InjectConnection() connection: Connection, options: ReliabilityAlertOutboxOptions = {}) {
    this.collection = connection.collection('shared_reliability_alert_outbox');
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 12;
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1_000 || this.leaseMs > 300_000 ||
        !Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 100) {
      throw new TypeError('RELIABILITY_ALERT_OUTBOX_OPTIONS_INVALID');
    }
  }

  async ensureIndexes(): Promise<void> {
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
        !(message.occurredAt instanceof Date) || !Number.isFinite(message.occurredAt.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_MESSAGE_INVALID');
    }
    const contentHash = createHash('sha256').update(JSON.stringify({
      ...message,
      occurredAt: message.occurredAt.toISOString(),
    })).digest('hex');
    try {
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
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const existing = await this.collection.findOne({ alertId: message.alertId }, { session }) as unknown as (StoredAlert & { contentHash: string }) | null;
      if (!existing || existing.contentHash !== contentHash) {
        throw new Error('SHARED_RELIABILITY_ALERT_IDENTITY_CONFLICT');
      }
    }
  }

  async claimNext(workerId: string, now = new Date()): Promise<ReliabilityAlertClaim | null> {
    if (!validWorkerId(workerId) || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError('RELIABILITY_ALERT_CLAIM_INPUT_INVALID');
    }
    const leaseToken = randomUUID();
    const candidate = await this.collection.findOne({
      attempts: { $lt: this.maxAttempts },
      $or: [
        { status: 'PENDING', availableAt: { $lte: now } },
        { status: 'PROCESSING', leaseUntil: { $lte: now } },
      ],
    }, { projection: { _id: 1 }, sort: { availableAt: 1, createdAt: 1 } }) as unknown as { _id: unknown } | null;
    if (!candidate) return null;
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
    } as never);
    if (update.matchedCount !== 1) return null;
    const row = await this.collection.findOne({ _id: candidate._id, leaseToken }) as unknown as StoredAlert | null;
    if (!row) return null;
    return {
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
  }

  async markPublished(claim: ReliabilityAlertClaim, publishedAt = new Date()): Promise<boolean> {
    const result = await this.collection.updateOne({
      alertId: claim.alertId,
      status: 'PROCESSING',
      leaseToken: claim.leaseToken,
      fence: claim.fence,
      workerId: claim.workerId,
    } as never, {
      $set: { status: 'PUBLISHED', publishedAt, leaseUntil: null, leaseToken: null, workerId: null },
      $unset: { lastErrorCode: '' },
    } as never);
    return result.matchedCount === 1;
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
    } as never);
    if (result.matchedCount !== 1) return 'STALE';
    return dead ? 'DEAD' : 'RETRY';
  }

  async countByStatus(): Promise<Record<AlertStatus, number>> {
    const statuses: AlertStatus[] = ['PENDING', 'PROCESSING', 'PUBLISHED', 'DEAD'];
    const counts = await Promise.all(statuses.map(status => this.collection.countDocuments({ status })));
    return Object.fromEntries(statuses.map((status, index) => [status, counts[index] ?? 0])) as Record<AlertStatus, number>;
  }
}
