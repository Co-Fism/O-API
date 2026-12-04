import { createHash } from 'node:crypto';
import type { AuditCryptoProvider, AuditSignatureAlgorithm } from './AuditKeyProvider.js';
import { createAuditSignatureBytes } from './AuditSignatureBytes.js';

export interface AwsS3CheckpointVersion {
  Key?: string;
  VersionId?: string;
  IsLatest?: boolean;
}
export interface AwsS3CheckpointDeleteMarker {
  Key?: string;
  VersionId?: string;
  IsLatest?: boolean;
}
export interface AwsS3ListCheckpointVersionsInput {
  Bucket: string;
  Prefix: string;
  KeyMarker?: string;
  VersionIdMarker?: string;
  MaxKeys: number;
}
export interface AwsS3ListCheckpointVersionsOutput {
  Versions?: readonly AwsS3CheckpointVersion[];
  DeleteMarkers?: readonly AwsS3CheckpointDeleteMarker[];
  IsTruncated?: boolean;
  NextKeyMarker?: string;
  NextVersionIdMarker?: string;
}
export interface AwsS3ReadCheckpointVersionInput {
  Bucket: string;
  Key: string;
  VersionId: string;
}
export interface AwsS3ReadCheckpointVersionOutput {
  Body: Uint8Array;
  VersionId: string;
  ObjectLockMode: 'COMPLIANCE' | 'GOVERNANCE' | null;
  RetainUntilDate: Date | null;
  ChecksumSHA256: string;
}
export type AwsS3ListCheckpointVersionsOperation =
  (input: AwsS3ListCheckpointVersionsInput) => Promise<AwsS3ListCheckpointVersionsOutput>;
export type AwsS3ReadCheckpointVersionOperation =
  (input: AwsS3ReadCheckpointVersionInput) => Promise<AwsS3ReadCheckpointVersionOutput>;

export interface AwsS3ExpectedAuditHead {
  sequence: number;
  recordHash: string;
}
export interface AwsS3AuditCheckpointVerification {
  streamId: string;
  checked: number;
  valid: boolean;
  complete: boolean;
  latestSequence: number;
  latestRecordHash: string;
  firstInvalidSequence: number | null;
  reason: string;
}
interface StoredCheckpoint {
  schemaVersion: 1;
  streamIdHash: string;
  sequence: number;
  previousHash: string;
  recordHash: string;
  keyId: string;
  signatureAlgorithm: AuditSignatureAlgorithm;
  signature: string;
  appendedAt: string;
  retainedUntil: string;
}

const ZERO_HASH = '0'.repeat(64);
const HEX_HASH = /^[a-f0-9]{64}$/;
const SEQUENCE_KEY = /^(\d{20})\.json$/;

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}

function parseCheckpoint(body: Uint8Array): StoredCheckpoint | null {
  try {
    const text = Buffer.from(body).toString('utf8');
    const value = JSON.parse(text) as Record<string, unknown>;
    const allowed = ['schemaVersion', 'streamIdHash', 'sequence', 'previousHash', 'recordHash',
      'keyId', 'signatureAlgorithm', 'signature', 'appendedAt', 'retainedUntil'];
    if (Object.keys(value).length !== allowed.length || Object.keys(value).some(key => !allowed.includes(key)) ||
        value.schemaVersion !== 1 || typeof value.streamIdHash !== 'string' || !HEX_HASH.test(value.streamIdHash) ||
        !Number.isSafeInteger(value.sequence) || (value.sequence as number) < 1 ||
        typeof value.previousHash !== 'string' || !HEX_HASH.test(value.previousHash) ||
        typeof value.recordHash !== 'string' || !HEX_HASH.test(value.recordHash) ||
        typeof value.keyId !== 'string' || !value.keyId.trim() || value.keyId.length > 2048 ||
        !['HMAC_SHA256', 'AWS_KMS_ECDSA_SHA_256'].includes(String(value.signatureAlgorithm)) ||
        typeof value.signature !== 'string' || !value.signature || value.signature.length > 512 ||
        typeof value.appendedAt !== 'string' || !Number.isFinite(Date.parse(value.appendedAt)) ||
        typeof value.retainedUntil !== 'string' || !Number.isFinite(Date.parse(value.retainedUntil))) return null;
    if (canonical(value) !== text) return null;
    return value as unknown as StoredCheckpoint;
  } catch {
    return null;
  }
}

/**
 * Independently verifies the immutable S3 checkpoint history for one Audit
 * stream. The caller supplies ListObjectVersions and version-specific
 * GetObject + GetObjectRetention operations backed by a read-only AWS role.
 */
export class AwsS3AuditCheckpointVerifier {
  private readonly prefix: string;
  private readonly maxCheckpoints: number;
  private readonly maxCheckpointBytes: number;

  constructor(
    private readonly bucket: string,
    private readonly crypto: AuditCryptoProvider,
    private readonly listVersions: AwsS3ListCheckpointVersionsOperation,
    private readonly readVersion: AwsS3ReadCheckpointVersionOperation,
    options: { prefix?: string; maxCheckpoints?: number; maxCheckpointBytes?: number } = {},
  ) {
    this.prefix = options.prefix ?? 'audit-checkpoints/v1';
    this.maxCheckpoints = options.maxCheckpoints ?? 10_000;
    this.maxCheckpointBytes = options.maxCheckpointBytes ?? 16_384;
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') ||
        !/^[A-Za-z0-9][A-Za-z0-9/_-]{0,150}$/.test(this.prefix) ||
        this.prefix.endsWith('/') || this.prefix.includes('//') ||
        this.prefix.split('/').some(part => part === '.' || part === '..') ||
        !Number.isSafeInteger(this.maxCheckpoints) || this.maxCheckpoints < 1 || this.maxCheckpoints > 100_000 ||
        !Number.isSafeInteger(this.maxCheckpointBytes) || this.maxCheckpointBytes < 1024 || this.maxCheckpointBytes > 65_536) {
      throw new TypeError('AWS_S3_AUDIT_CHECKPOINT_VERIFIER_CONFIGURATION_INVALID');
    }
  }

  async verifyStream(streamId: string, expectedHead?: AwsS3ExpectedAuditHead): Promise<AwsS3AuditCheckpointVerification> {
    if (!/^[A-Za-z0-9][A-Za-z0-9%:._/-]{0,190}$/.test(streamId) ||
        (expectedHead !== undefined && (!Number.isSafeInteger(expectedHead.sequence) || expectedHead.sequence < 0 ||
          typeof expectedHead.recordHash !== 'string' || !HEX_HASH.test(expectedHead.recordHash) ||
          (expectedHead.sequence === 0 && expectedHead.recordHash !== ZERO_HASH)))) {
      throw new TypeError('AWS_S3_AUDIT_CHECKPOINT_VERIFICATION_INPUT_INVALID');
    }

    const streamIdHash = createHash('sha256').update(streamId, 'utf8').digest('hex');
    const prefix = this.prefix + '/' + streamIdHash + '/';
    const versions: AwsS3CheckpointVersion[] = [];
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    const seenCursors = new Set<string>();

    for (;;) {
      const page = await this.listVersions({
        Bucket: this.bucket, Prefix: prefix, MaxKeys: 1000,
        ...(keyMarker ? { KeyMarker: keyMarker } : {}),
        ...(versionIdMarker ? { VersionIdMarker: versionIdMarker } : {}),
      });
      if (!page || !Array.isArray(page.Versions ?? []) || !Array.isArray(page.DeleteMarkers ?? []) ||
          (page.Versions ?? []).length > 1000 || (page.DeleteMarkers ?? []).length > 1000 ||
          typeof page.IsTruncated !== 'boolean') {
        return this.result(streamId, 0, false, false, 0, ZERO_HASH, null, 'S3_VERSION_LIST_RESPONSE_INVALID');
      }
      const deleteMarkers = page.DeleteMarkers ?? [];
      if (deleteMarkers.length > 0) {
        return this.result(streamId, 0, false, true, 0, ZERO_HASH, null, 'S3_CHECKPOINT_DELETE_MARKER_FOUND');
      }
      for (const item of page.Versions ?? []) {
        if (typeof item.Key !== 'string' || !item.Key.startsWith(prefix) ||
            typeof item.VersionId !== 'string' || !item.VersionId || item.VersionId === 'null') {
          return this.result(streamId, 0, false, true, 0, ZERO_HASH, null, 'S3_CHECKPOINT_VERSION_ID_INVALID');
        }
        versions.push(item);
        if (versions.length > this.maxCheckpoints) {
          return this.result(streamId, 0, true, false, 0, ZERO_HASH, null, 'CHECKPOINT_SCAN_LIMIT_REACHED');
        }
      }
      if (!page.IsTruncated) break;
      if (typeof page.NextKeyMarker !== 'string' || !page.NextKeyMarker) {
        return this.result(streamId, 0, false, false, 0, ZERO_HASH, null, 'S3_VERSION_LIST_CURSOR_INVALID');
      }
      const cursor = page.NextKeyMarker + '\u001f' + (page.NextVersionIdMarker ?? '');
      if (seenCursors.has(cursor)) {
        return this.result(streamId, 0, false, false, 0, ZERO_HASH, null, 'S3_VERSION_LIST_CURSOR_REPEATED');
      }
      seenCursors.add(cursor);
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }

    const bySequence = new Map<number, AwsS3CheckpointVersion>();
    for (const item of versions) {
      const match = SEQUENCE_KEY.exec(item.Key!.slice(prefix.length));
      if (!match) return this.result(streamId, 0, false, true, 0, ZERO_HASH, null, 'S3_CHECKPOINT_OBJECT_KEY_INVALID');
      const sequence = Number(match[1]);
      if (!Number.isSafeInteger(sequence) || sequence < 1 || bySequence.has(sequence)) {
        return this.result(streamId, 0, false, true, sequence, ZERO_HASH, sequence, 'S3_CHECKPOINT_DUPLICATE_VERSION');
      }
      if (item.IsLatest !== true) {
        return this.result(streamId, 0, false, true, sequence, ZERO_HASH, sequence, 'S3_CHECKPOINT_VERSION_NOT_LATEST');
      }
      bySequence.set(sequence, item);
    }

    let previousHash = ZERO_HASH;
    let latestSequence = 0;
    for (let sequence = 1; sequence <= bySequence.size; sequence += 1) {
      const version = bySequence.get(sequence);
      if (!version) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_SEQUENCE_GAP');
      }
      const key = prefix + String(sequence).padStart(20, '0') + '.json';
      if (version.Key !== key) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_OBJECT_KEY_MISMATCH');
      }
      const stored = await this.readVersion({ Bucket: this.bucket, Key: key, VersionId: version.VersionId! });
      if (!(stored.Body instanceof Uint8Array) || stored.Body.byteLength > this.maxCheckpointBytes ||
          stored.VersionId !== version.VersionId || stored.ObjectLockMode !== 'COMPLIANCE' ||
          !(stored.RetainUntilDate instanceof Date) || !Number.isFinite(stored.RetainUntilDate.getTime()) ||
          typeof stored.ChecksumSHA256 !== 'string' ||
          createHash('sha256').update(stored.Body).digest('base64') !== stored.ChecksumSHA256) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_IMMUTABILITY_METADATA_INVALID');
      }
      const checkpointHash = createHash('sha256').update(stored.Body).digest('hex');
      const checkpoint = parseCheckpoint(stored.Body);
      if (!checkpoint || checkpoint.streamIdHash !== streamIdHash || checkpoint.sequence !== sequence ||
          checkpoint.previousHash !== previousHash ||
          !Number.isFinite(Date.parse(checkpoint.retainedUntil)) ||
          Date.parse(checkpoint.retainedUntil) <= Date.parse(checkpoint.appendedAt) ||
          Date.parse(checkpoint.retainedUntil) > stored.RetainUntilDate.getTime()) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_CONTENT_INVALID');
      }
      const appendedAt = new Date(checkpoint.appendedAt);
      const signatureBytes = createAuditSignatureBytes({
        streamId, sequence, previousHash: checkpoint.previousHash, recordHash: checkpoint.recordHash,
        keyId: checkpoint.keyId, appendedAt, signatureAlgorithm: checkpoint.signatureAlgorithm,
      });
      if (!await this.crypto.verify(checkpoint.keyId, checkpoint.signatureAlgorithm, signatureBytes, checkpoint.signature)) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_SIGNATURE_INVALID');
      }
      if (checkpointHash !== createHash('sha256').update(Buffer.from(canonical(checkpoint), 'utf8')).digest('hex')) {
        return this.result(streamId, sequence - 1, false, true, latestSequence, previousHash, sequence, 'S3_CHECKPOINT_CANONICAL_HASH_MISMATCH');
      }
      previousHash = checkpoint.recordHash;
      latestSequence = sequence;
    }

    if (expectedHead) {
      if (latestSequence < expectedHead.sequence) {
        return this.result(streamId, bySequence.size, false, true, latestSequence, previousHash,
          latestSequence + 1, 'EXTERNAL_CHECKPOINT_BEHIND_DATABASE');
      }
      if (latestSequence > expectedHead.sequence) {
        return this.result(streamId, bySequence.size, false, true, latestSequence, previousHash,
          expectedHead.sequence + 1, 'DATABASE_HEAD_BEHIND_EXTERNAL_CHECKPOINT');
      }
      if (previousHash !== expectedHead.recordHash) {
        return this.result(streamId, bySequence.size, false, true, latestSequence, previousHash,
          latestSequence, 'DATABASE_HEAD_HASH_MISMATCH');
      }
    }
    return this.result(streamId, bySequence.size, true, true, latestSequence, previousHash, null, 'OK');
  }

  private result(streamId: string, checked: number, valid: boolean, complete: boolean,
    latestSequence: number, latestRecordHash: string, firstInvalidSequence: number | null, reason: string): AwsS3AuditCheckpointVerification {
    return { streamId, checked, valid, complete, latestSequence, latestRecordHash, firstInvalidSequence, reason };
  }
}
