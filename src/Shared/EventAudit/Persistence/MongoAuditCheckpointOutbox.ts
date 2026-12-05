import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import type { AuditCheckpointInput, AuditCheckpointPublishResult } from './AwsS3ImmutableAuditCheckpointStore.js';

type CheckpointStatus = 'PENDING' | 'PROCESSING' | 'PUBLISHED' | 'DEAD';
type StoredCheckpoint = AuditCheckpointInput & {
  checkpointId: string;
  contentHash: string;
  status: CheckpointStatus;
  attempts: number;
  replayCount: number;
  fence: number;
  availableAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  workerId: string | null;
  lastErrorCode: string | null;
  publishedAt: Date | null;
  createdAt: Date;
};
export interface AuditCheckpointClaim extends AuditCheckpointInput {
  checkpointId: string;
  leaseToken: string;
  fence: number;
  attempts: number;
  workerId: string;
}
export interface MongoAuditCheckpointOutboxOptions {
  leaseMs?: number;
  maxAttempts?: number;
  maxActive?: number;
}
const DEFAULT_MAX_ACTIVE = 100_000;

function validWorkerId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(value);
}
function checkpointId(input: Pick<AuditCheckpointInput, 'streamId' | 'sequence'>): string {
  return createHash('sha256').update(input.streamId + '\u001f' + input.sequence).digest('hex');
}
function contentHash(input: AuditCheckpointInput): string {
  return createHash('sha256').update(JSON.stringify({
    streamId: input.streamId, sequence: input.sequence, previousHash: input.previousHash,
    recordHash: input.recordHash, keyId: input.keyId, signatureAlgorithm: input.signatureAlgorithm,
    signature: input.signature, appendedAt: input.appendedAt.toISOString(),
  })).digest('hex');
}
function validateInput(input: AuditCheckpointInput): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9%:._/-]{0,190}$/.test(input.streamId) ||
      !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
      !/^[a-f0-9]{64}$/.test(input.previousHash) || !/^[a-f0-9]{64}$/.test(input.recordHash) ||
      typeof input.keyId !== 'string' || !input.keyId.trim() || input.keyId.length > 2048 ||
      !['HMAC_SHA256', 'AWS_KMS_ECDSA_SHA_256'].includes(input.signatureAlgorithm) ||
      typeof input.signature !== 'string' || !input.signature || input.signature.length > 512 ||
      !(input.appendedAt instanceof Date) || !Number.isFinite(input.appendedAt.getTime())) {
    throw new TypeError('AUDIT_CHECKPOINT_OUTBOX_INPUT_INVALID');
  }
}

/**
 * Transactional outbox for external audit anchors. The intent is committed in
 * the same Mongo transaction as the signed audit row and stream head. Delivery
 * is at-least-once; the S3 publisher's conditional object key makes retries safe.
 */
@Injectable()
export class MongoAuditCheckpointOutbox {
  private readonly collection: ReturnType<Connection['collection']>;
  private readonly capacity: ReturnType<Connection['collection']>;
  private readonly connection: Connection;
  private readonly leaseMs: number;
  private readonly maxAttempts: number;
  private readonly maxActive: number;

  constructor(@InjectConnection() connection: Connection, options: MongoAuditCheckpointOutboxOptions = {}) {
    this.connection = connection;
    this.collection = connection.collection('shared_audit_checkpoint_outbox');
    this.capacity = connection.collection('shared_audit_checkpoint_capacity');
    this.leaseMs = options.leaseMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 12;
    this.maxActive = options.maxActive ?? DEFAULT_MAX_ACTIVE;
    if (!Number.isSafeInteger(this.leaseMs) || this.leaseMs < 1_000 || this.leaseMs > 300_000 ||
        !Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 100 ||
        !Number.isSafeInteger(this.maxActive) || this.maxActive < 1 || this.maxActive > DEFAULT_MAX_ACTIVE) {
      throw new TypeError('AUDIT_CHECKPOINT_OUTBOX_OPTIONS_INVALID');
    }
  }

  async ensureIndexes(): Promise<void> {
    const activeCount = await this.collection.countDocuments({ status: { $in: ['PENDING', 'PROCESSING'] } });
    await this.capacity.updateOne({ _id: 'global' } as never,
      { $setOnInsert: { activeCount, maximum: this.maxActive } } as never, { upsert: true });
    const ledger = await this.capacity.findOne({ _id: 'global' } as never) as unknown as { activeCount: number; maximum: number } | null;
    if (!ledger || ledger.maximum !== this.maxActive || ledger.activeCount !== activeCount || ledger.activeCount > ledger.maximum) {
      throw new Error('AUDIT_CHECKPOINT_CAPACITY_LEDGER_INVALID');
    }
    await this.collection.createIndex({ checkpointId: 1 }, { unique: true, name: 'uniq_shared_audit_checkpoint_id' });
    await this.collection.createIndex({ streamId: 1, sequence: 1 }, { unique: true, name: 'uniq_shared_audit_checkpoint_stream_sequence' });
    await this.collection.createIndex({ status: 1, availableAt: 1, createdAt: 1 }, { name: 'shared_audit_checkpoint_pending_idx' });
    await this.collection.createIndex({ status: 1, leaseUntil: 1, createdAt: 1 }, { name: 'shared_audit_checkpoint_lease_idx' });
  }

  async enqueue(input: AuditCheckpointInput, session: ClientSession): Promise<void> {
    if (!session || !session.inTransaction()) throw new Error('AUDIT_CHECKPOINT_ENQUEUE_REQUIRES_ACTIVE_TRANSACTION');
    validateInput(input);
    const id = checkpointId(input);
    const hash = contentHash(input);
    const existing = await this.collection.findOne({ checkpointId: id }, { session }) as unknown as StoredCheckpoint | null;
    if (existing) {
      if (existing.contentHash !== hash) throw new Error('AUDIT_CHECKPOINT_IDENTITY_CONFLICT');
      return;
    }
    const reserved = await this.capacity.updateOne(
      { _id: 'global', activeCount: { $lt: this.maxActive } } as never,
      { $inc: { activeCount: 1 } } as never,
      { session },
    );
    if (reserved.matchedCount !== 1) throw new Error('AUDIT_CHECKPOINT_OUTBOX_CAPACITY_EXCEEDED');
    await this.collection.insertOne({
      ...input,
      checkpointId: id,
      contentHash: hash,
      status: 'PENDING',
      attempts: 0,
      replayCount: 0,
      fence: 0,
      availableAt: input.appendedAt,
      leaseUntil: null,
      leaseToken: null,
      workerId: null,
      lastErrorCode: null,
      publishedAt: null,
      createdAt: new Date(),
    } as never, { session });
  }

  async claimNext(workerId: string, now = new Date()): Promise<AuditCheckpointClaim | null> {
    if (!validWorkerId(workerId) || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError('AUDIT_CHECKPOINT_CLAIM_INPUT_INVALID');
    }
    const leaseToken = randomUUID();
    const session = await this.connection.startSession();
    try {
      let claim: AuditCheckpointClaim | null = null;
      await session.withTransaction(async () => {
        const exhausted = await this.collection.updateMany({
          status: 'PROCESSING', leaseUntil: { $lte: now }, attempts: { $gte: this.maxAttempts },
        } as never, {
          $set: { status: 'DEAD', leaseUntil: null, leaseToken: null, workerId: null, lastErrorCode: 'CHECKPOINT_LEASE_EXHAUSTED' },
        } as never, { session });
        if (exhausted.modifiedCount > 0) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gte: exhausted.modifiedCount } } as never,
            { $inc: { activeCount: -exhausted.modifiedCount } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('AUDIT_CHECKPOINT_CAPACITY_COUNTER_CORRUPT');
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
        const row = await this.collection.findOne({ _id: candidate._id, leaseToken } as never, { session }) as unknown as StoredCheckpoint | null;
        if (!row) return;
        claim = {
          streamId: row.streamId, sequence: row.sequence, previousHash: row.previousHash, recordHash: row.recordHash,
          keyId: row.keyId, signatureAlgorithm: row.signatureAlgorithm, signature: row.signature, appendedAt: row.appendedAt,
          checkpointId: row.checkpointId, leaseToken, fence: row.fence, attempts: row.attempts, workerId,
        };
      });
      return claim;
    } finally {
      await session.endSession();
    }
  }

  async markPublished(claim: AuditCheckpointClaim, result: AuditCheckpointPublishResult, publishedAt = new Date()): Promise<boolean> {
    if (!result.objectKey || !/^[a-f0-9]{64}$/.test(result.checkpointHash) || !result.versionId ||
        !(result.retainedUntil instanceof Date) || !Number.isFinite(result.retainedUntil.getTime()) ||
        !(publishedAt instanceof Date) || !Number.isFinite(publishedAt.getTime())) {
      throw new TypeError('AUDIT_CHECKPOINT_PUBLISHED_RESULT_INVALID');
    }
    const session = await this.connection.startSession();
    try {
      let matched = false;
      await session.withTransaction(async () => {
        const update = await this.collection.updateOne({
          checkpointId: claim.checkpointId, status: 'PROCESSING', leaseToken: claim.leaseToken,
          fence: claim.fence, workerId: claim.workerId,
        } as never, {
          $set: { status: 'PUBLISHED', publishedAt, objectKey: result.objectKey, checkpointHash: result.checkpointHash,
            versionId: result.versionId, retainedUntil: result.retainedUntil, leaseUntil: null, leaseToken: null, workerId: null },
          $unset: { lastErrorCode: '' },
        } as never, { session });
        matched = update.matchedCount === 1;
        if (matched) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gt: 0 } } as never,
            { $inc: { activeCount: -1 } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('AUDIT_CHECKPOINT_CAPACITY_COUNTER_CORRUPT');
        }
      });
      return matched;
    } finally {
      await session.endSession();
    }
  }

  async markFailed(claim: AuditCheckpointClaim, errorCode: string, retryAt: Date, terminal = false): Promise<'RETRY' | 'DEAD' | 'STALE'> {
    if (!/^[A-Z0-9_.-]{1,100}$/.test(errorCode) || !(retryAt instanceof Date) || !Number.isFinite(retryAt.getTime()) ||
        typeof terminal !== 'boolean') {
      throw new TypeError('AUDIT_CHECKPOINT_FAILURE_INPUT_INVALID');
    }
    const dead = terminal || claim.attempts >= this.maxAttempts;
    const session = await this.connection.startSession();
    try {
      let outcome: 'RETRY' | 'DEAD' | 'STALE' = 'STALE';
      await session.withTransaction(async () => {
        const update = await this.collection.updateOne({
          checkpointId: claim.checkpointId, status: 'PROCESSING', leaseToken: claim.leaseToken,
          fence: claim.fence, workerId: claim.workerId,
        } as never, {
          $set: { status: dead ? 'DEAD' : 'PENDING', availableAt: retryAt, leaseUntil: null,
            leaseToken: null, workerId: null, lastErrorCode: errorCode },
        } as never, { session });
        if (update.matchedCount !== 1) return;
        if (dead) {
          const capacityUpdate = await this.capacity.updateOne(
            { _id: 'global', activeCount: { $gt: 0 } } as never,
            { $inc: { activeCount: -1 } } as never,
            { session },
          );
          if (capacityUpdate.matchedCount !== 1) throw new Error('AUDIT_CHECKPOINT_CAPACITY_COUNTER_CORRUPT');
          outcome = 'DEAD';
        } else outcome = 'RETRY';
      });
      return outcome;
    } finally {
      await session.endSession();
    }
  }


  /**
   * Requeues one terminal checkpoint under the caller's Mongo transaction.
   * The recovery service must authorize the operator and append its audit fact
   * in this same transaction before exposing this operation.
   */
  async replayDead(input: {
    checkpointId: string;
    expectedErrorCode: string;
    expectedAttempts: number;
    now?: Date;
  }, session: ClientSession): Promise<{ previousAttempts: number; replayCount: number }> {
    const now = input.now ?? new Date();
    if (!session || !session.inTransaction() ||
        !/^[a-f0-9]{64}$/.test(input.checkpointId) ||
        !/^[A-Z0-9_.-]{1,100}$/.test(input.expectedErrorCode) ||
        !Number.isSafeInteger(input.expectedAttempts) || input.expectedAttempts < 1 || input.expectedAttempts > 100 ||
        !(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError('AUDIT_CHECKPOINT_REPLAY_INPUT_INVALID');
    }
    const row = await this.collection.findOneAndUpdate({
      checkpointId: input.checkpointId,
      status: 'DEAD',
      lastErrorCode: input.expectedErrorCode,
      attempts: input.expectedAttempts,
    } as never, {
      $set: {
        status: 'PENDING', attempts: 0, availableAt: now,
        leaseUntil: null, leaseToken: null, workerId: null,
      },
      $inc: { replayCount: 1 },
    } as never, { returnDocument: 'after', session }) as unknown as StoredCheckpoint | null;
    if (!row) throw new Error('AUDIT_CHECKPOINT_REPLAY_STATE_CONFLICT');
    const capacityUpdate = await this.capacity.updateOne(
      { _id: 'global', activeCount: { $lt: this.maxActive } } as never,
      { $inc: { activeCount: 1 } } as never,
      { session },
    );
    if (capacityUpdate.matchedCount !== 1) throw new Error('AUDIT_CHECKPOINT_OUTBOX_CAPACITY_EXCEEDED');
    return { previousAttempts: input.expectedAttempts, replayCount: row.replayCount };
  }

  async countByStatus(): Promise<Record<CheckpointStatus, number>> {
    const statuses: CheckpointStatus[] = ['PENDING', 'PROCESSING', 'PUBLISHED', 'DEAD'];
    const counts = await Promise.all(statuses.map(status => this.collection.countDocuments({ status })));
    return Object.fromEntries(statuses.map((status, index) => [status, counts[index] ?? 0])) as Record<CheckpointStatus, number>;
  }

  async getOperationalStatus(): Promise<{ counts: Record<CheckpointStatus, number>; activeCount: number; maximum: number; actualActive: number; capacityConsistent: boolean }> {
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
        maximum === this.maxActive && activeCount >= 0 && activeCount <= maximum,
    };
  }
}
