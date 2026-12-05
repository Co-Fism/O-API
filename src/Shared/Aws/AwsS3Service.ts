import { createHash, timingSafeEqual } from 'node:crypto';
import {
  DeleteObjectCommand, GetObjectLockConfigurationCommand, GetBucketVersioningCommand, GetObjectCommand,
  GetObjectRetentionCommand, HeadBucketCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, type S3Client,
} from '@aws-sdk/client-s3';
import { AwsServiceError, normalizeAwsError } from './AwsServiceError.js';
import { executeAwsRequest } from './AwsRequestExecutor.js';
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const OBJECT_KEY_MAX = 1024;
export interface AwsS3Object { body: Uint8Array; versionId: string | null; contentType: string | null; checksumSha256: string | null; checksumVerified: boolean; etag: string | null; }
export class AwsS3Service {
  #client: S3Client;
  #allowDestructiveOperations: boolean;
  constructor(
    client: S3Client,
    private readonly timeoutMs = 5000,
    allowDestructiveOperations = false,
  ) {
    this.#client = client;
    this.#allowDestructiveOperations = allowDestructiveOperations;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30000) throw new TypeError('AWS_S3_TIMEOUT_INVALID');
  }
  private send<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return executeAwsRequest(operation, this.timeoutMs, 'AWS_S3_REQUEST_TIMEOUT');
  }
  async assertBucketExists(bucket: string): Promise<void> {
    this.assertBucket(bucket);
    await this.send(signal => this.#client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal: signal }));
  }
  async getBucketReadiness(bucket: string): Promise<{ versioningEnabled: boolean; objectLockEnabled: boolean }> {
    this.assertBucket(bucket);
    const versioning = await this.send(signal => this.#client.send(new GetBucketVersioningCommand({ Bucket: bucket }), { abortSignal: signal }));
    let objectLockEnabled = false;
    try {
      const lock = await this.send(signal => this.#client.send(new GetObjectLockConfigurationCommand({ Bucket: bucket }), { abortSignal: signal }));
      objectLockEnabled = lock.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled';
    } catch (error) {
      if (!(error instanceof AwsServiceError) || error.kind !== 'NOT_FOUND' ||
          !['ObjectLockConfigurationNotFoundError', 'NoSuchObjectLockConfiguration'].includes(error.code)) throw error;
    }
    return { versioningEnabled: versioning.Status === 'Enabled', objectLockEnabled };
  }
  async putObject(input: { bucket: string; key: string; body: Uint8Array; contentType: string; checksumSha256?: string; ifNoneMatch?: '*'; objectLockMode?: 'COMPLIANCE' | 'GOVERNANCE'; retainUntil?: Date }): Promise<{ versionId: string | null; etag: string | null; checksumSha256: string }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    if (!(input.body instanceof Uint8Array) || input.body.byteLength > 5 * 1024 * 1024 || typeof input.contentType !== 'string' || input.contentType.length < 1 || input.contentType.length > 150 || /[\r\n\u0000]/.test(input.contentType) ||
      (input.ifNoneMatch !== undefined && input.ifNoneMatch !== '*') || ((input.objectLockMode === undefined) !== (input.retainUntil === undefined)) ||
      (input.retainUntil !== undefined && (!(input.retainUntil instanceof Date) || !Number.isFinite(input.retainUntil.getTime()) || input.retainUntil <= new Date())) ||
      (input.checksumSha256 !== undefined && !/^[A-Za-z0-9+/]{43}=$/.test(input.checksumSha256))) throw new TypeError('AWS_S3_PUT_OBJECT_INPUT_INVALID');
    const checksumSha256 = createHash('sha256').update(input.body).digest('base64');
    if (input.checksumSha256 !== undefined && input.checksumSha256 !== checksumSha256) {
      throw new TypeError('AWS_S3_CHECKSUM_INPUT_MISMATCH');
    }
    let result;
    try {
      result = await this.send(signal => this.#client.send(new PutObjectCommand({
        Bucket: input.bucket, Key: input.key, Body: input.body, ContentType: input.contentType,
        ChecksumSHA256: checksumSha256, ...(input.ifNoneMatch ? { IfNoneMatch: input.ifNoneMatch } : {}),
        ...(input.objectLockMode ? { ObjectLockMode: input.objectLockMode, ObjectLockRetainUntilDate: input.retainUntil } : {}),
      }), { abortSignal: signal }));
    } catch (error) {
      if (!input.ifNoneMatch || !(error instanceof AwsServiceError) ||
          (!error.retryable && error.kind !== 'CONFLICT')) throw error;
      let existing: Awaited<ReturnType<AwsS3Service['headObject']>>;
      try {
        existing = await this.headObject({ bucket: input.bucket, key: input.key });
      } catch (reconciliationError) {
        if (reconciliationError instanceof AwsServiceError && reconciliationError.kind === 'NOT_FOUND') throw error;
        throw new AwsServiceError('AWS_S3_WRITE_OUTCOME_UNKNOWN', 'TRANSIENT');
      }
      if (existing.checksumSha256 === checksumSha256 && existing.contentLength === input.body.byteLength && existing.contentType === input.contentType) {
        return { versionId: existing.versionId, etag: existing.etag, checksumSha256 };
      }
      throw new AwsServiceError('AWS_S3_CONDITIONAL_WRITE_CONFLICT', 'CONFLICT');
    }
    return { versionId: result.VersionId ?? null, etag: result.ETag ?? null, checksumSha256 };
  }
  async getObject(input: { bucket: string; key: string; versionId?: string; maxBytes?: number }): Promise<AwsS3Object> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const maxBytes = input.maxBytes ?? 5 * 1024 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 20 * 1024 * 1024) throw new TypeError('AWS_S3_READ_LIMIT_INVALID');
    const result = await this.send(signal => this.#client.send(new GetObjectCommand({ Bucket: input.bucket, Key: input.key, ChecksumMode: 'ENABLED', ...(input.versionId ? { VersionId: input.versionId } : {}) }), { abortSignal: signal }));
    if (!result.Body || !(Symbol.asyncIterator in Object(result.Body))) throw new Error('AWS_S3_OBJECT_BODY_INVALID');
    const body = result.Body as AsyncIterable<Uint8Array> & { destroy?: (error?: Error) => void };
    const chunks: Buffer[] = []; let total = 0; let streamTimedOut = false;
    const streamTimer = setTimeout(() => {
      streamTimedOut = true;
      body.destroy?.(new AwsServiceError('AWS_S3_STREAM_TIMEOUT', 'TRANSIENT'));
    }, this.timeoutMs);
    try {
      for await (const chunk of body) {
        if (!(chunk instanceof Uint8Array)) throw new TypeError('AWS_S3_OBJECT_CHUNK_INVALID');
        total += chunk.byteLength;
        if (total > maxBytes) {
          body.destroy?.();
          throw new TypeError('AWS_S3_OBJECT_TOO_LARGE');
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch (error) {
      body.destroy?.();
      if (streamTimedOut) throw new AwsServiceError('AWS_S3_STREAM_TIMEOUT', 'TRANSIENT');
      if (error instanceof AwsServiceError || error instanceof TypeError) throw error;
      throw normalizeAwsError(error);
    } finally {
      clearTimeout(streamTimer);
    }
    const bodyBytes = Buffer.concat(chunks, total);
    let checksumVerified = false;
    const metadataChecksum = result.Metadata?.['o-api-sha256'] ?? null;
    const fullObjectChecksum = metadataChecksum ??
      (result.ChecksumSHA256 && result.ChecksumType !== 'COMPOSITE' ? result.ChecksumSHA256 : null);
    if (fullObjectChecksum !== null) {
      if (!/^[A-Za-z0-9+/]{43}=$/.test(fullObjectChecksum)) {
        throw new AwsServiceError('AWS_S3_CHECKSUM_METADATA_INVALID', 'INVALID_REQUEST');
      }
      const expected = Buffer.from(fullObjectChecksum, 'base64');
      const actual = createHash('sha256').update(bodyBytes).digest();
      if (expected.byteLength !== actual.byteLength || !timingSafeEqual(expected, actual)) {
        throw new AwsServiceError('AWS_S3_CHECKSUM_MISMATCH', 'INVALID_REQUEST');
      }
      checksumVerified = true;
    }
    return { body: bodyBytes, versionId: result.VersionId ?? null, contentType: result.ContentType ?? null,
      checksumSha256: metadataChecksum ?? result.ChecksumSHA256 ?? null, checksumVerified, etag: result.ETag ?? null };
  }
  async headObject(input: { bucket: string; key: string; versionId?: string }): Promise<{ versionId: string | null; contentLength: number | null; contentType: string | null; checksumSha256: string | null; etag: string | null }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const result = await this.send(signal => this.#client.send(new HeadObjectCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}), ChecksumMode: 'ENABLED' }), { abortSignal: signal }));
    return { versionId: result.VersionId ?? null, contentLength: result.ContentLength ?? null, contentType: result.ContentType ?? null, checksumSha256: result.ChecksumSHA256 ?? null, etag: result.ETag ?? null };
  }
  async getRetention(input: { bucket: string; key: string; versionId?: string }): Promise<{ mode: 'COMPLIANCE' | 'GOVERNANCE' | null; retainUntil: Date | null }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const result = await this.send(signal => this.#client.send(new GetObjectRetentionCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}) }), { abortSignal: signal }));
    return { mode: result.Retention?.Mode ?? null, retainUntil: result.Retention?.RetainUntilDate ?? null };
  }
  async listObjectVersions(input: { bucket: string; prefix: string; keyMarker?: string; versionIdMarker?: string; maxKeys?: number }): Promise<{ versions: readonly { key: string; versionId: string; isLatest: boolean }[]; deleteMarkers: readonly { key: string; versionId: string; isLatest: boolean }[]; isTruncated: boolean; nextKeyMarker: string | null; nextVersionIdMarker: string | null }> {
    this.assertBucket(input.bucket);
    if (typeof input.prefix !== 'string' || input.prefix.length > OBJECT_KEY_MAX || !Number.isSafeInteger(input.maxKeys ?? 1000) || (input.maxKeys ?? 1000) < 1 || (input.maxKeys ?? 1000) > 1000) throw new TypeError('AWS_S3_LIST_VERSIONS_INPUT_INVALID');
    const result = await this.send(signal => this.#client.send(new ListObjectVersionsCommand({ Bucket: input.bucket, Prefix: input.prefix, MaxKeys: input.maxKeys ?? 1000, ...(input.keyMarker ? { KeyMarker: input.keyMarker } : {}), ...(input.versionIdMarker ? { VersionIdMarker: input.versionIdMarker } : {}) }), { abortSignal: signal }));
    return {
      versions: (result.Versions ?? []).flatMap(item => item.Key && item.VersionId ? [{ key: item.Key, versionId: item.VersionId, isLatest: item.IsLatest === true }] : []),
      deleteMarkers: (result.DeleteMarkers ?? []).flatMap(item => item.Key && item.VersionId ? [{ key: item.Key, versionId: item.VersionId, isLatest: item.IsLatest === true }] : []),
      isTruncated: result.IsTruncated === true, nextKeyMarker: result.NextKeyMarker ?? null, nextVersionIdMarker: result.NextVersionIdMarker ?? null,
    };
  }
  async deleteObject(input: { bucket: string; key: string; versionId?: string }): Promise<void> {
    if (!this.#allowDestructiveOperations) throw new AwsServiceError('AWS_S3_DELETE_DISABLED', 'ACCESS_DENIED');
    this.assertBucket(input.bucket); this.assertKey(input.key);
    await this.send(signal => this.#client.send(new DeleteObjectCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}) }), { abortSignal: signal }));
  }
  private assertBucket(bucket: string): void {
    if (typeof bucket !== 'string' || !BUCKET.test(bucket) || bucket.includes('..') || bucket.includes('.-') || bucket.includes('-.') ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bucket)) throw new TypeError('AWS_S3_BUCKET_INVALID');
  }
  private assertKey(key: string): void {
    if (typeof key !== 'string' || key.length < 1 || key.length > OBJECT_KEY_MAX || key.startsWith('/') ||
        /[\u0000-\u001f\u007f]/.test(key) || key.split('/').some(part => part === '..' || part === '.')) throw new TypeError('AWS_S3_OBJECT_KEY_INVALID');
  }
}
