import { createHash } from 'node:crypto';
import type { AuditCryptoProvider, AuditSignatureAlgorithm } from './AuditKeyProvider.js';
import { createAuditSignatureBytes } from './AuditSignatureBytes.js';

export interface AuditCheckpointInput {
  streamId: string;
  sequence: number;
  previousHash: string;
  recordHash: string;
  keyId: string;
  signatureAlgorithm: AuditSignatureAlgorithm;
  signature: string;
  appendedAt: Date;
}

export interface AwsS3PutCheckpointInput {
  Bucket: string;
  Key: string;
  Body: Uint8Array;
  ContentType: 'application/json';
  IfNoneMatch: '*';
  ObjectLockMode: 'COMPLIANCE';
  ObjectLockRetainUntilDate: Date;
  ChecksumSHA256: string;
}
export interface AwsS3PutCheckpointOutput { VersionId?: string; }
export interface AwsS3ExistingCheckpoint {
  Body: Uint8Array;
  VersionId: string;
  ObjectLockMode: 'COMPLIANCE' | 'GOVERNANCE' | null;
  RetainUntilDate: Date | null;
}
export interface AwsS3BucketReadiness {
  versioningEnabled: boolean;
  objectLockEnabled: boolean;
}
export type AwsS3PutCheckpointOperation = (input: AwsS3PutCheckpointInput) => Promise<AwsS3PutCheckpointOutput>;
/** Must combine GetObject with GetObjectRetention for the returned current version. */
export type AwsS3GetCheckpointOperation = (input: { Bucket: string; Key: string }) => Promise<AwsS3ExistingCheckpoint>;
export type AwsS3AssertBucketReady = () => Promise<AwsS3BucketReadiness>;

export interface AuditCheckpointPublishResult {
  objectKey: string;
  checkpointHash: string;
  versionId: string;
  retainedUntil: Date;
  alreadyPublished: boolean;
}

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}

function isPreconditionFailed(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const value = error as { name?: unknown; $metadata?: { httpStatusCode?: unknown }; $response?: { statusCode?: unknown } };
  return value.name === 'PreconditionFailed' || value.name === 'ConditionalRequestConflict' && value.$metadata?.httpStatusCode === 412 ||
    value.$metadata?.httpStatusCode === 412 || value.$response?.statusCode === 412;
}

export class AwsS3ImmutableAuditCheckpointStore {
  constructor(
    private readonly bucket: string,
    private readonly crypto: AuditCryptoProvider,
    private readonly putObject: AwsS3PutCheckpointOperation,
    private readonly getExistingObject: AwsS3GetCheckpointOperation,
    private readonly assertBucketReady: AwsS3AssertBucketReady,
    private readonly options: { prefix?: string; retentionDays: number },
  ) {
    const prefix = options.prefix ?? 'audit-checkpoints/v1';
    const ipv4Parts = bucket.split('.');
    const looksLikeIpv4 = ipv4Parts.length === 4 && ipv4Parts.every(part =>
      part.length >= 1 && part.length <= 3 && [...part].every(char => char >= '0' && char <= '9'));
    const invalidPrefix = prefix.endsWith('/') || prefix.includes('//') ||
      prefix.split('/').some(part => part === '.' || part === '..');
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..') ||
        bucket.includes('.-') || bucket.includes('-.') || looksLikeIpv4 ||
        !/^[A-Za-z0-9][A-Za-z0-9/_-]{0,150}$/.test(prefix) || invalidPrefix ||
        !Number.isSafeInteger(options.retentionDays) || options.retentionDays < 1 || options.retentionDays > 36_500) {
      throw new TypeError('AWS_S3_AUDIT_CHECKPOINT_CONFIGURATION_INVALID');
    }
  }

  async publish(input: AuditCheckpointInput): Promise<AuditCheckpointPublishResult> {
    if (!/^[A-Za-z0-9][A-Za-z0-9%:._/-]{0,190}$/.test(input.streamId) ||
        !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
        !/^[a-f0-9]{64}$/.test(input.previousHash) || !/^[a-f0-9]{64}$/.test(input.recordHash) ||
        typeof input.keyId !== 'string' || !input.keyId.trim() || input.keyId.length > 2048 ||
        typeof input.signature !== 'string' || input.signature.length < 1 || input.signature.length > 512 ||
        !(input.appendedAt instanceof Date) || !Number.isFinite(input.appendedAt.getTime())) {
      throw new TypeError('AUDIT_CHECKPOINT_INPUT_INVALID');
    }

    const signedBytes = createAuditSignatureBytes({
      streamId: input.streamId,
      sequence: input.sequence,
      previousHash: input.previousHash,
      recordHash: input.recordHash,
      keyId: input.keyId,
      appendedAt: input.appendedAt,
      signatureAlgorithm: input.signatureAlgorithm,
    });
    if (!await this.crypto.verify(input.keyId, input.signatureAlgorithm, signedBytes, input.signature)) {
      throw new Error('AUDIT_CHECKPOINT_SIGNATURE_INVALID');
    }

    const readiness = await this.assertBucketReady();
    if (!readiness.versioningEnabled || !readiness.objectLockEnabled) {
      throw new Error('AWS_S3_AUDIT_BUCKET_NOT_IMMUTABLE');
    }

    const retainedUntil = new Date(input.appendedAt.getTime() + this.options.retentionDays * 86_400_000);
    if (!Number.isFinite(retainedUntil.getTime()) || retainedUntil <= input.appendedAt || retainedUntil <= new Date()) {
      throw new Error('AUDIT_CHECKPOINT_RETENTION_DATE_INVALID');
    }
    const checkpoint = {
      schemaVersion: 1,
      streamIdHash: createHash('sha256').update(input.streamId, 'utf8').digest('hex'),
      sequence: input.sequence,
      previousHash: input.previousHash,
      recordHash: input.recordHash,
      keyId: input.keyId,
      signatureAlgorithm: input.signatureAlgorithm,
      signature: input.signature,
      appendedAt: input.appendedAt.toISOString(),
      retainedUntil: retainedUntil.toISOString(),
    };
    const body = Buffer.from(canonical(checkpoint), 'utf8');
    const checksum = createHash('sha256').update(body).digest();
    const checkpointHash = checksum.toString('hex');
    const objectKey = (this.options.prefix ?? 'audit-checkpoints/v1') + '/' +
      createHash('sha256').update(input.streamId, 'utf8').digest('hex') + '/' +
      String(input.sequence).padStart(20, '0') + '.json';
    const request: AwsS3PutCheckpointInput = {
      Bucket: this.bucket,
      Key: objectKey,
      Body: body,
      ContentType: 'application/json',
      IfNoneMatch: '*',
      ObjectLockMode: 'COMPLIANCE',
      ObjectLockRetainUntilDate: retainedUntil,
      ChecksumSHA256: checksum.toString('base64'),
    };

    try {
      const result = await this.putObject(request);
      if (!result.VersionId || result.VersionId === 'null') {
        throw new Error('AWS_S3_AUDIT_CHECKPOINT_VERSION_ID_MISSING');
      }
      return { objectKey, checkpointHash, versionId: result.VersionId, retainedUntil, alreadyPublished: false };
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error;
      const existing = await this.getExistingObject({ Bucket: this.bucket, Key: objectKey });
      if (!(existing.Body instanceof Uint8Array) || !existing.VersionId || existing.VersionId === 'null' ||
          existing.ObjectLockMode !== 'COMPLIANCE' || !(existing.RetainUntilDate instanceof Date) ||
          existing.RetainUntilDate.getTime() < retainedUntil.getTime() ||
          !Buffer.from(existing.Body).equals(body)) {
        throw new Error('AUDIT_CHECKPOINT_IMMUTABLE_KEY_CONFLICT');
      }
      return { objectKey, checkpointHash, versionId: existing.VersionId, retainedUntil, alreadyPublished: true };
    }
  }
}
).test(bucket) ||
        /^\\d{1,3}(?:\\.\\d{1,3}){3}$/.test(bucket) ||
        !/^[A-Za-z0-9][A-Za-z0-9/_-]{0,150}$/.test(prefix) || prefix.endsWith('/') ||
        prefix.split('/').some(part => part === '.' || part === '..') ||
        !Number.isSafeInteger(options.retentionDays) || options.retentionDays < 1 || options.retentionDays > 36_500) {
      throw new TypeError('AWS_S3_AUDIT_CHECKPOINT_CONFIGURATION_INVALID');
    }
  }

  async publish(input: AuditCheckpointInput): Promise<AuditCheckpointPublishResult> {
    if (!/^[A-Za-z0-9][A-Za-z0-9%:._/-]{0,190}$/.test(input.streamId) ||
        !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
        !/^[a-f0-9]{64}$/.test(input.previousHash) || !/^[a-f0-9]{64}$/.test(input.recordHash) ||
        typeof input.keyId !== 'string' || !input.keyId.trim() || input.keyId.length > 2048 ||
        typeof input.signature !== 'string' || input.signature.length < 1 || input.signature.length > 512 ||
        !(input.appendedAt instanceof Date) || !Number.isFinite(input.appendedAt.getTime())) {
      throw new TypeError('AUDIT_CHECKPOINT_INPUT_INVALID');
    }

    const signedBytes = createAuditSignatureBytes({
      streamId: input.streamId,
      sequence: input.sequence,
      previousHash: input.previousHash,
      recordHash: input.recordHash,
      keyId: input.keyId,
      appendedAt: input.appendedAt,
      signatureAlgorithm: input.signatureAlgorithm,
    });
    if (!await this.crypto.verify(input.keyId, input.signatureAlgorithm, signedBytes, input.signature)) {
      throw new Error('AUDIT_CHECKPOINT_SIGNATURE_INVALID');
    }

    const readiness = await this.assertBucketReady();
    if (!readiness.versioningEnabled || !readiness.objectLockEnabled) {
      throw new Error('AWS_S3_AUDIT_BUCKET_NOT_IMMUTABLE');
    }

    const retainedUntil = new Date(input.appendedAt.getTime() + this.options.retentionDays * 86_400_000);
    if (!Number.isFinite(retainedUntil.getTime()) || retainedUntil <= input.appendedAt || retainedUntil <= new Date()) {
      throw new Error('AUDIT_CHECKPOINT_RETENTION_DATE_INVALID');
    }
    const checkpoint = {
      schemaVersion: 1,
      streamIdHash: createHash('sha256').update(input.streamId, 'utf8').digest('hex'),
      sequence: input.sequence,
      previousHash: input.previousHash,
      recordHash: input.recordHash,
      keyId: input.keyId,
      signatureAlgorithm: input.signatureAlgorithm,
      signature: input.signature,
      appendedAt: input.appendedAt.toISOString(),
      retainedUntil: retainedUntil.toISOString(),
    };
    const body = Buffer.from(canonical(checkpoint), 'utf8');
    const checksum = createHash('sha256').update(body).digest();
    const checkpointHash = checksum.toString('hex');
    const objectKey = (this.options.prefix ?? 'audit-checkpoints/v1') + '/' +
      createHash('sha256').update(input.streamId, 'utf8').digest('hex') + '/' +
      String(input.sequence).padStart(20, '0') + '.json';
    const request: AwsS3PutCheckpointInput = {
      Bucket: this.bucket,
      Key: objectKey,
      Body: body,
      ContentType: 'application/json',
      IfNoneMatch: '*',
      ObjectLockMode: 'COMPLIANCE',
      ObjectLockRetainUntilDate: retainedUntil,
      ChecksumSHA256: checksum.toString('base64'),
    };

    try {
      const result = await this.putObject(request);
      if (!result.VersionId || result.VersionId === 'null') {
        throw new Error('AWS_S3_AUDIT_CHECKPOINT_VERSION_ID_MISSING');
      }
      return { objectKey, checkpointHash, versionId: result.VersionId, retainedUntil, alreadyPublished: false };
    } catch (error) {
      if (!isPreconditionFailed(error)) throw error;
      const existing = await this.getExistingObject({ Bucket: this.bucket, Key: objectKey });
      if (!(existing.Body instanceof Uint8Array) || !existing.VersionId || existing.VersionId === 'null' ||
          existing.ObjectLockMode !== 'COMPLIANCE' || !(existing.RetainUntilDate instanceof Date) ||
          existing.RetainUntilDate.getTime() < retainedUntil.getTime() ||
          !Buffer.from(existing.Body).equals(body)) {
        throw new Error('AUDIT_CHECKPOINT_IMMUTABLE_KEY_CONFLICT');
      }
      return { objectKey, checkpointHash, versionId: existing.VersionId, retainedUntil, alreadyPublished: true };
    }
  }
}
