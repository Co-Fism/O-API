import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection, ClientSession } from 'mongoose';
import { AuditRecordSchema, type AuditRecord } from '../Contracts/AuditRecord.js';
import { HmacSha256AuditSigner, type AuditCryptoProvider, type AuditKeyProvider } from './AuditKeyProvider.js';
import type { AuditPersistencePort, AuditStreamVerification, StoredAuditRecord } from './AuditPersistencePort.js';
import { MongoReliabilitySignalRecorder } from './MongoReliabilitySignalRecorder.js';
import { createAuditSignatureBytes } from './AuditSignatureBytes.js';
import { MongoAuditCheckpointOutbox } from './MongoAuditCheckpointOutbox.js';

const RECORDS = 'shared_audit_records';
const HEADS = 'shared_audit_stream_heads';
const ZERO_HASH = '0'.repeat(64);

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}


export function createAuditStreamId(record: Pick<AuditRecord, 'module' | 'tenantId'>): string {
  const scope = record.tenantId ? 'tenant/' + encodeURIComponent(record.tenantId) : 'global';
  const streamId = scope + '/module/' + encodeURIComponent(record.module);
  if (streamId.length > 191) throw new TypeError('AUDIT_STREAM_ID_TOO_LONG');
  return streamId;
}

function hashRecord(record: AuditRecord): string {
  return createHash('sha256').update(canonical(record), 'utf8').digest('hex');
}

@Injectable()
export class MongoAppendOnlyAuditStore implements AuditPersistencePort {
  private readonly records: ReturnType<Connection['collection']>;
  private readonly heads: ReturnType<Connection['collection']>;
  private readonly signer: AuditCryptoProvider;

  constructor(
    @InjectConnection() connection: Connection,
    @Inject(Symbol.for('O_API_AUDIT_KEY_PROVIDER')) keys: AuditKeyProvider | AuditCryptoProvider,
    @Optional() @Inject(MongoReliabilitySignalRecorder) private readonly reliabilityRecorder?: MongoReliabilitySignalRecorder,
    @Optional() @Inject(MongoAuditCheckpointOutbox) private readonly checkpointOutbox?: MongoAuditCheckpointOutbox,
  ) {
    this.records = connection.collection(RECORDS);
    this.heads = connection.collection(HEADS);
    this.signer = 'activeKey' in keys ? new HmacSha256AuditSigner(keys) : keys;
  }

  async ensureIndexes(): Promise<void> {
    await this.records.createIndex({ auditId: 1 }, { unique: true, name: 'uniq_shared_audit_id' });
    await this.records.createIndex({ streamId: 1, sequence: 1 }, { unique: true, name: 'uniq_shared_audit_stream_sequence' });
    await this.records.createIndex({ 'record.operationId': 1, 'record.occurredAt': -1 }, { name: 'shared_audit_operation_history' });
    await this.records.createIndex({ 'record.tenantId': 1, streamId: 1, sequence: -1 }, { name: 'shared_audit_tenant_stream_history' });
    await this.heads.createIndex({ streamId: 1 }, { unique: true, name: 'uniq_shared_audit_stream_head' });
    await this.checkpointOutbox?.ensureIndexes();
  }

  async append(input: AuditRecord, streamId: string, session: ClientSession): Promise<StoredAuditRecord> {
    if (!session || !session.inTransaction()) throw new Error('SHARED_AUDIT_APPEND_REQUIRES_ACTIVE_TRANSACTION');
    const record = AuditRecordSchema.parse(input) as AuditRecord;
    if (streamId !== createAuditStreamId(record)) throw new TypeError('AUDIT_STREAM_SCOPE_MISMATCH');
    const recordHash = hashRecord(record);
    const auditId = record.auditId;
    const existing = await this.records.findOne({ auditId }, { session }) as unknown as StoredAuditRecord | null;
    if (existing) {
      if (existing.streamId !== streamId || existing.recordHash !== recordHash) {
        throw new Error('SHARED_AUDIT_IDENTITY_CONFLICT');
      }
      return existing;
    }
    const keyId = await this.signer.activeKeyId(); // resolve once so rotation cannot split one append across keys
    const head = await this.heads.findOneAndUpdate(
      { streamId },
      [{ $set: {
        sequence: { $add: [{ $ifNull: ['$sequence', 0] }, 1] },
        previousHash: { $ifNull: ['$recordHash', ZERO_HASH] },
        updatedAt: '$$NOW',
      } }],
      { upsert: true, returnDocument: 'after', session },
    ) as unknown as { sequence: number; previousHash: string; updatedAt: Date } | null;
    if (!head || !Number.isSafeInteger(head.sequence) || head.sequence < 1 || !/^[a-f0-9]{64}$/.test(head.previousHash) || !(head.updatedAt instanceof Date)) {
      throw new Error('SHARED_AUDIT_STREAM_HEAD_INVALID');
    }
    const signatureAlgorithm = this.signer.activeSignatureAlgorithm;
    const signatureInput = {
      streamId, sequence: head.sequence, previousHash: head.previousHash, recordHash, keyId,
      appendedAt: head.updatedAt, signatureAlgorithm,
    };
    const signature = await this.signer.signWithKey(keyId, createAuditSignatureBytes(signatureInput));
    if (signature.keyId !== keyId || signature.signatureAlgorithm !== signatureAlgorithm) {
      throw new Error('SHARED_AUDIT_SIGNATURE_PROVIDER_IDENTITY_MISMATCH');
    }
    const stored: StoredAuditRecord = {
      auditId, streamId, sequence: head.sequence, record,
      previousHash: head.previousHash, recordHash,
      keyId: signature.keyId, signature: signature.signature, signatureAlgorithm: signature.signatureAlgorithm, appendedAt: head.updatedAt,
    };
    await this.records.insertOne(stored as never, { session });
    const headUpdate = await this.heads.updateOne(
      { streamId, sequence: head.sequence, previousHash: head.previousHash },
      { $set: { recordHash, keyId: signature.keyId, signature, signatureAlgorithm: signature.signatureAlgorithm } },
      { session },
    );
    if (headUpdate.matchedCount !== 1) throw new Error('SHARED_AUDIT_STREAM_HEAD_CAS_FAILED');
    if (this.checkpointOutbox) {
      await this.checkpointOutbox.enqueue({
        streamId, sequence: head.sequence, previousHash: head.previousHash, recordHash,
        keyId: signature.keyId, signatureAlgorithm: signature.signatureAlgorithm,
        signature: signature.signature, appendedAt: head.updatedAt,
      }, session);
    }
    return stored;
  }

  private async reportIntegrityFailure(result: AuditStreamVerification): Promise<AuditStreamVerification> {
    if (this.reliabilityRecorder && result.firstInvalidSequence !== null) {
      await this.reliabilityRecorder.record({
        category: 'AUDIT_INTEGRITY',
        severity: 'CRITICAL',
        source: 'SharedEvent.AppendOnlyAudit',
        errorCode: result.reason,
        subjectId: result.streamId,
        occurredAt: new Date(),
        details: { firstInvalidSequence: result.firstInvalidSequence, checked: result.checked },
      }, result.streamId + ':' + result.firstInvalidSequence + ':' + result.reason);
    }
    return result;
  }

  async verifyStream(streamId: string, options: { afterSequence?: number; limit?: number } = {}): Promise<AuditStreamVerification> {
    const afterSequence = options.afterSequence ?? 0;
    const limit = options.limit ?? 1000;
    if (!/^[A-Za-z0-9][A-Za-z0-9%:._/-]{0,190}$/.test(streamId) ||
        !Number.isSafeInteger(afterSequence) || afterSequence < 0 ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 10_000) {
      throw new TypeError('AUDIT_VERIFICATION_RANGE_INVALID');
    }
    const docs = await this.records.find({ streamId, sequence: { $gt: afterSequence } })
      .sort({ sequence: 1 }).limit(limit).toArray() as unknown as StoredAuditRecord[];
    let expectedSequence = afterSequence + 1;
    let previousHash = afterSequence === 0 ? ZERO_HASH : null;
    if (afterSequence > 0) {
      const prior = await this.records.findOne({ streamId, sequence: afterSequence }) as unknown as StoredAuditRecord | null;
      if (!prior) return this.reportIntegrityFailure({ streamId, checked: 0, valid: false, complete: false, firstInvalidSequence: afterSequence, reason: 'SEQUENCE_GAP' });
      previousHash = prior.recordHash;
    }
    for (const item of docs) {
      if (item.sequence !== expectedSequence) return this.reportIntegrityFailure({ streamId, checked: expectedSequence - afterSequence - 1, valid: false, complete: false, firstInvalidSequence: expectedSequence, reason: 'SEQUENCE_GAP' });
      if (item.previousHash !== previousHash) return this.reportIntegrityFailure({ streamId, checked: item.sequence - afterSequence - 1, valid: false, complete: false, firstInvalidSequence: item.sequence, reason: 'PREVIOUS_HASH_MISMATCH' });
      const parsed = AuditRecordSchema.safeParse(item.record);
      if (!parsed.success || item.auditId !== parsed.data.auditId || hashRecord(parsed.data as AuditRecord) !== item.recordHash) {
        return this.reportIntegrityFailure({ streamId, checked: item.sequence - afterSequence - 1, valid: false, complete: false, firstInvalidSequence: item.sequence, reason: 'RECORD_HASH_MISMATCH' });
      }
      const bytes = createAuditSignatureBytes({
        streamId, sequence: item.sequence, previousHash: item.previousHash,
        recordHash: item.recordHash, keyId: item.keyId, appendedAt: item.appendedAt,
        ...(item.signatureAlgorithm ? { signatureAlgorithm: item.signatureAlgorithm } : {}),
      });
      const signatureAlgorithm = item.signatureAlgorithm ?? 'HMAC_SHA256';
      if (!await this.signer.verify(item.keyId, signatureAlgorithm, bytes, item.signature)) {
        return this.reportIntegrityFailure({ streamId, checked: item.sequence - afterSequence - 1, valid: false, complete: false, firstInvalidSequence: item.sequence, reason: 'SIGNATURE_INVALID' });
      }
      previousHash = item.recordHash;
      expectedSequence++;
    }
    let complete = false;
    if (docs.length < limit) {
      const head = await this.heads.findOne({ streamId }) as unknown as { sequence: number; recordHash: string } | null;
      const lastSequence = expectedSequence - 1;
      if ((head?.sequence ?? 0) !== lastSequence || (head?.recordHash ?? ZERO_HASH) !== previousHash) {
        return this.reportIntegrityFailure({ streamId, checked: docs.length, valid: false, complete: false, firstInvalidSequence: lastSequence + 1, reason: 'SEQUENCE_GAP' });
      }
      complete = true;
    }
    return { streamId, checked: docs.length, valid: true, complete, firstInvalidSequence: null, reason: 'OK' };
  }
}
