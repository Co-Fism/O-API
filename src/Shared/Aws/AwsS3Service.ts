import {
  DeleteObjectCommand, GetBucketObjectLockConfigurationCommand, GetBucketVersioningCommand, GetObjectCommand,
  GetObjectRetentionCommand, HeadBucketCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, type S3Client,
} from '@aws-sdk/client-s3';
import { withAwsErrorMapping } from './AwsServiceError.js';
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const OBJECT_KEY_MAX = 1024;
export interface AwsS3Object { body: Uint8Array; versionId: string | null; contentType: string | null; checksumSha256: string | null; etag: string | null; }
export class AwsS3Service {
  constructor(private readonly client: S3Client) {}
  async assertBucketExists(bucket: string): Promise<void> { this.assertBucket(bucket); await withAwsErrorMapping(() => this.client.send(new HeadBucketCommand({ Bucket: bucket }))); }
  async getBucketReadiness(bucket: string): Promise<{ versioningEnabled: boolean; objectLockEnabled: boolean }> {
    this.assertBucket(bucket);
    const [versioning, lock] = await Promise.all([
      withAwsErrorMapping(() => this.client.send(new GetBucketVersioningCommand({ Bucket: bucket }))),
      withAwsErrorMapping(() => this.client.send(new GetBucketObjectLockConfigurationCommand({ Bucket: bucket }))),
    ]);
    return { versioningEnabled: versioning.Status === 'Enabled', objectLockEnabled: lock.ObjectLockConfiguration?.ObjectLockEnabled === 'Enabled' };
  }
  async putObject(input: { bucket: string; key: string; body: Uint8Array; contentType: string; checksumSha256?: string; ifNoneMatch?: '*'; objectLockMode?: 'COMPLIANCE' | 'GOVERNANCE'; retainUntil?: Date }): Promise<{ versionId: string | null; etag: string | null }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    if (!(input.body instanceof Uint8Array) || input.body.byteLength > 5 * 1024 * 1024 || typeof input.contentType !== 'string' || input.contentType.length < 1 || input.contentType.length > 150 ||
      (input.ifNoneMatch !== undefined && input.ifNoneMatch !== '*') || ((input.objectLockMode === undefined) !== (input.retainUntil === undefined)) ||
      (input.retainUntil !== undefined && (!(input.retainUntil instanceof Date) || !Number.isFinite(input.retainUntil.getTime()) || input.retainUntil <= new Date())) ||
      (input.checksumSha256 !== undefined && !/^[A-Za-z0-9+/]{43}=$/.test(input.checksumSha256))) throw new TypeError('AWS_S3_PUT_OBJECT_INPUT_INVALID');
    const result = await withAwsErrorMapping(() => this.client.send(new PutObjectCommand({
      Bucket: input.bucket, Key: input.key, Body: input.body, ContentType: input.contentType,
      ...(input.checksumSha256 ? { ChecksumSHA256: input.checksumSha256 } : {}), ...(input.ifNoneMatch ? { IfNoneMatch: input.ifNoneMatch } : {}),
      ...(input.objectLockMode ? { ObjectLockMode: input.objectLockMode, ObjectLockRetainUntilDate: input.retainUntil } : {}),
    })));
    return { versionId: result.VersionId ?? null, etag: result.ETag ?? null };
  }
  async getObject(input: { bucket: string; key: string; versionId?: string; maxBytes?: number }): Promise<AwsS3Object> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const maxBytes = input.maxBytes ?? 5 * 1024 * 1024;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 20 * 1024 * 1024) throw new TypeError('AWS_S3_READ_LIMIT_INVALID');
    const result = await withAwsErrorMapping(() => this.client.send(new GetObjectCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}) })));
    if (!result.Body || !(Symbol.asyncIterator in Object(result.Body))) throw new Error('AWS_S3_OBJECT_BODY_INVALID');
    const chunks: Buffer[] = []; let total = 0;
    for await (const chunk of result.Body as AsyncIterable<Uint8Array>) {
      if (!(chunk instanceof Uint8Array)) throw new Error('AWS_S3_OBJECT_CHUNK_INVALID');
      total += chunk.byteLength; if (total > maxBytes) throw new Error('AWS_S3_OBJECT_TOO_LARGE'); chunks.push(Buffer.from(chunk));
    }
    return { body: Buffer.concat(chunks, total), versionId: result.VersionId ?? null, contentType: result.ContentType ?? null, checksumSha256: result.ChecksumSHA256 ?? null, etag: result.ETag ?? null };
  }
  async headObject(input: { bucket: string; key: string; versionId?: string }): Promise<{ versionId: string | null; contentLength: number | null; checksumSha256: string | null; etag: string | null }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const result = await withAwsErrorMapping(() => this.client.send(new HeadObjectCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}), ChecksumMode: 'ENABLED' })));
    return { versionId: result.VersionId ?? null, contentLength: result.ContentLength ?? null, checksumSha256: result.ChecksumSHA256 ?? null, etag: result.ETag ?? null };
  }
  async getRetention(input: { bucket: string; key: string; versionId?: string }): Promise<{ mode: 'COMPLIANCE' | 'GOVERNANCE' | null; retainUntil: Date | null }> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    const result = await withAwsErrorMapping(() => this.client.send(new GetObjectRetentionCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}) })));
    return { mode: result.Retention?.Mode ?? null, retainUntil: result.Retention?.RetainUntilDate ?? null };
  }
  async listObjectVersions(input: { bucket: string; prefix: string; keyMarker?: string; versionIdMarker?: string; maxKeys?: number }): Promise<{ versions: readonly { key: string; versionId: string; isLatest: boolean }[]; deleteMarkers: readonly { key: string; versionId: string; isLatest: boolean }[]; isTruncated: boolean; nextKeyMarker: string | null; nextVersionIdMarker: string | null }> {
    this.assertBucket(input.bucket);
    if (typeof input.prefix !== 'string' || input.prefix.length > OBJECT_KEY_MAX || !Number.isSafeInteger(input.maxKeys ?? 1000) || (input.maxKeys ?? 1000) < 1 || (input.maxKeys ?? 1000) > 1000) throw new TypeError('AWS_S3_LIST_VERSIONS_INPUT_INVALID');
    const result = await withAwsErrorMapping(() => this.client.send(new ListObjectVersionsCommand({ Bucket: input.bucket, Prefix: input.prefix, MaxKeys: input.maxKeys ?? 1000, ...(input.keyMarker ? { KeyMarker: input.keyMarker } : {}), ...(input.versionIdMarker ? { VersionIdMarker: input.versionIdMarker } : {}) })));
    return {
      versions: (result.Versions ?? []).flatMap(item => item.Key && item.VersionId ? [{ key: item.Key, versionId: item.VersionId, isLatest: item.IsLatest === true }] : []),
      deleteMarkers: (result.DeleteMarkers ?? []).flatMap(item => item.Key && item.VersionId ? [{ key: item.Key, versionId: item.VersionId, isLatest: item.IsLatest === true }] : []),
      isTruncated: result.IsTruncated === true, nextKeyMarker: result.NextKeyMarker ?? null, nextVersionIdMarker: result.NextVersionIdMarker ?? null,
    };
  }
  async deleteObject(input: { bucket: string; key: string; versionId?: string }): Promise<void> {
    this.assertBucket(input.bucket); this.assertKey(input.key);
    await withAwsErrorMapping(() => this.client.send(new DeleteObjectCommand({ Bucket: input.bucket, Key: input.key, ...(input.versionId ? { VersionId: input.versionId } : {}) })));
  }
  private assertBucket(bucket: string): void { if (typeof bucket !== 'string' || !BUCKET.test(bucket) || bucket.includes('..') || bucket.includes('.-') || bucket.includes('-.')) throw new TypeError('AWS_S3_BUCKET_INVALID'); }
  private assertKey(key: string): void { if (typeof key !== 'string' || key.length < 1 || key.length > OBJECT_KEY_MAX || key.startsWith('/') || key.split('/').some(part => part === '..' || part === '.')) throw new TypeError('AWS_S3_OBJECT_KEY_INVALID'); }
}
