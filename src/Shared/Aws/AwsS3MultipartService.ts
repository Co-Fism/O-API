import { createHash, timingSafeEqual } from 'node:crypto';
import { CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { executeAwsRequest } from './AwsRequestExecutor.js';
import { AwsServiceError } from './AwsServiceError.js';

const MIN_PART_SIZE = 5 * 1024 * 1024;
const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const MAX_PART_SIZE = 64 * 1024 * 1024;
const MAX_PARTS = 10_000;
const MAX_OBJECT_BYTES = 5 * 1024 * 1024 * 1024;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

export interface AwsS3MultipartUploadInput {
  bucket: string;
  key: string;
  body: AsyncIterable<Uint8Array>;
  contentType: string;
  expectedLength: number;
  /** Base64-encoded SHA-256 of the complete object, calculated by the trusted caller. */
  checksumSha256: string;
  /** Stable operation identifier; never derive this from an untrusted HTTP header. */
  idempotencyKey: string;
  partSizeBytes?: number;
}

export interface AwsS3MultipartUploadResult {
  versionId: string | null;
  etag: string | null;
  checksumSha256: string;
  idempotent: boolean;
}

/**
 * Bounded, sequential multipart upload. At most one part buffer is retained and one
 * UploadPart request is in flight. The caller must supply a trusted whole-object digest
 * so ambiguous CompleteMultipartUpload outcomes can be reconciled without buffering the file.
 */
export class AwsS3MultipartService {
  #client: S3Client;
  constructor(client: S3Client, private readonly timeoutMs = 30_000) {
    this.#client = client;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
      throw new TypeError('AWS_S3_MULTIPART_TIMEOUT_INVALID');
    }
  }

  private send<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return executeAwsRequest(operation, this.timeoutMs, 'AWS_S3_MULTIPART_REQUEST_TIMEOUT');
  }

  async upload(input: AwsS3MultipartUploadInput): Promise<AwsS3MultipartUploadResult> {
    this.validate(input);
    const partSize = input.partSizeBytes ?? DEFAULT_PART_SIZE;
    const existing = await this.head(input.bucket, input.key);
    if (existing) {
      if (existing.contentLength === input.expectedLength && existing.contentType === input.contentType &&
          existing.metadata?.['o-api-sha256'] === input.checksumSha256 &&
          existing.metadata?.['o-api-idempotency-key'] === input.idempotencyKey) {
        return { versionId: existing.versionId ?? null, etag: existing.etag ?? null, checksumSha256: input.checksumSha256, idempotent: true };
      }
      throw new AwsServiceError('AWS_S3_MULTIPART_CONFLICT', 'CONFLICT');
    }

    const created = await this.send(signal => this.#client.send(new CreateMultipartUploadCommand({
      Bucket: input.bucket,
      Key: input.key,
      ContentType: input.contentType,
      Metadata: {
        'o-api-sha256': input.checksumSha256,
        'o-api-idempotency-key': input.idempotencyKey,
      },
    }), { abortSignal: signal }));
    const uploadId = created.UploadId;
    if (typeof uploadId !== 'string' || uploadId.length < 1 || uploadId.length > 1024) {
      throw new Error('AWS_S3_MULTIPART_UPLOAD_ID_INVALID');
    }

    const iterator = input.body[Symbol.asyncIterator]();
    const partBuffer = Buffer.allocUnsafe(partSize);
    const completedParts: { ETag: string; PartNumber: number }[] = [];
    let buffered = 0;
    let total = 0;
    const digest = createHash('sha256');
    let completionAttempted = false;
    try {
      while (true) {
        const next = await this.nextWithDeadline(iterator);
        if (next.done) break;
        if (!(next.value instanceof Uint8Array)) throw new TypeError('AWS_S3_MULTIPART_CHUNK_INVALID');
        let offset = 0;
        while (offset < next.value.byteLength) {
          const remaining = input.expectedLength - total;
          if (remaining <= 0) throw new TypeError('AWS_S3_MULTIPART_LENGTH_EXCEEDED');
          const copied = Math.min(partSize - buffered, next.value.byteLength - offset, remaining);
          const slice = next.value.subarray(offset, offset + copied);
          digest.update(slice);
          partBuffer.set(slice, buffered);
          buffered += copied;
          offset += copied;
          total += copied;
          if (buffered === partSize) {
            await this.uploadPart(input.bucket, input.key, uploadId, completedParts.length + 1, partBuffer.subarray(0, buffered), completedParts);
            buffered = 0;
          }
        }
        if (offset < next.value.byteLength) throw new TypeError('AWS_S3_MULTIPART_LENGTH_EXCEEDED');
      }

      if (total !== input.expectedLength) throw new TypeError('AWS_S3_MULTIPART_LENGTH_MISMATCH');
      const actualDigest = digest.digest();
      const expectedDigest = Buffer.from(input.checksumSha256, 'base64');
      if (actualDigest.byteLength !== expectedDigest.byteLength || !timingSafeEqual(actualDigest, expectedDigest)) {
        throw new TypeError('AWS_S3_MULTIPART_CHECKSUM_MISMATCH');
      }
      if (buffered > 0) await this.uploadPart(input.bucket, input.key, uploadId, completedParts.length + 1, partBuffer.subarray(0, buffered), completedParts);
      if (completedParts.length < 1 || completedParts.length > MAX_PARTS) throw new TypeError('AWS_S3_MULTIPART_PART_COUNT_INVALID');

      completionAttempted = true;
      try {
        const result = await this.send(signal => this.#client.send(new CompleteMultipartUploadCommand({
          Bucket: input.bucket,
          Key: input.key,
          UploadId: uploadId,
          MultipartUpload: { Parts: completedParts },
          IfNoneMatch: '*',
        }), { abortSignal: signal }));
        return { versionId: result.VersionId ?? null, etag: result.ETag ?? null, checksumSha256: input.checksumSha256, idempotent: false };
      } catch (error) {
        if (error instanceof AwsServiceError &&
            (error.kind === 'ACCESS_DENIED' || error.kind === 'INVALID_REQUEST')) throw error;
        let reconciled: Awaited<ReturnType<AwsS3MultipartService['head']>>;
        try {
          reconciled = await this.head(input.bucket, input.key);
        } catch (reconciliationError) {
          if (reconciliationError instanceof AwsServiceError &&
              (reconciliationError.kind === 'ACCESS_DENIED' || reconciliationError.kind === 'INVALID_REQUEST')) {
            throw reconciliationError;
          }
          throw new AwsServiceError('AWS_S3_MULTIPART_OUTCOME_UNKNOWN', 'TRANSIENT');
        }
        if (reconciled && reconciled.contentLength === input.expectedLength && reconciled.contentType === input.contentType &&
            reconciled.metadata?.['o-api-sha256'] === input.checksumSha256 &&
            reconciled.metadata?.['o-api-idempotency-key'] === input.idempotencyKey) {
          return { versionId: reconciled.versionId ?? null, etag: reconciled.etag ?? null, checksumSha256: input.checksumSha256, idempotent: true };
        }
        if (reconciled) throw new AwsServiceError('AWS_S3_MULTIPART_CONFLICT', 'CONFLICT');
        throw new AwsServiceError('AWS_S3_MULTIPART_OUTCOME_UNKNOWN', 'TRANSIENT');
      }
    } catch (error) {
      if (!completionAttempted) {
        await this.send(signal => this.#client.send(new AbortMultipartUploadCommand({
          Bucket: input.bucket, Key: input.key, UploadId: uploadId,
        }), { abortSignal: signal })).catch(() => undefined);
      }
      try {
        const closing = iterator.return?.();
        if (closing) void Promise.resolve(closing).catch(() => undefined);
      } catch { /* best-effort source cancellation; preserve the original upload failure */ }
      throw error;
    } finally {
      partBuffer.fill(0);
    }
  }

  private async uploadPart(
    bucket: string, key: string, uploadId: string, partNumber: number, body: Uint8Array,
    completed: { ETag: string; PartNumber: number }[],
  ): Promise<void> {
    if (partNumber > MAX_PARTS) throw new TypeError('AWS_S3_MULTIPART_PART_COUNT_INVALID');
    const result = await this.send(signal => this.#client.send(new UploadPartCommand({
      Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: body,
    }), { abortSignal: signal }));
    if (typeof result.ETag !== 'string' || result.ETag.length < 1 || result.ETag.length > 256) {
      throw new Error('AWS_S3_MULTIPART_PART_RESPONSE_INVALID');
    }
    completed.push({ ETag: result.ETag, PartNumber: partNumber });
  }

  private async head(bucket: string, key: string): Promise<{
    contentLength?: number | undefined; contentType?: string | undefined; metadata?: Record<string, string> | undefined; versionId?: string | undefined; etag?: string | undefined;
  } | null> {
    try {
      const result = await this.send(signal => this.#client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal }));
      return {
        contentLength: result.ContentLength,
        contentType: result.ContentType,
        metadata: result.Metadata,
        versionId: result.VersionId,
        etag: result.ETag,
      };
    } catch (error) {
      if (error instanceof AwsServiceError && error.kind === 'NOT_FOUND') return null;
      throw error;
    }
  }

  private async nextWithDeadline<T>(iterator: AsyncIterator<T>): Promise<IteratorResult<T>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        iterator.next(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AwsServiceError('AWS_S3_MULTIPART_STREAM_TIMEOUT', 'TRANSIENT')), this.timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private validate(input: AwsS3MultipartUploadInput): void {
    if (!input || typeof input.bucket !== 'string' || !BUCKET.test(input.bucket) ||
        input.bucket.includes('..') || input.bucket.includes('.-') || input.bucket.includes('-.') ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(input.bucket)) throw new TypeError('AWS_S3_BUCKET_INVALID');
    if (typeof input.key !== 'string' || input.key.length < 1 || input.key.length > 1024 ||
        input.key.startsWith('/') || /[\u0000-\u001f\u007f]/.test(input.key) ||
        input.key.split('/').some(part => part === '..' || part === '.')) throw new TypeError('AWS_S3_OBJECT_KEY_INVALID');
    if (!input.body || typeof input.body[Symbol.asyncIterator] !== 'function') throw new TypeError('AWS_S3_MULTIPART_STREAM_INVALID');
    if (!Number.isSafeInteger(input.expectedLength) || input.expectedLength < MIN_PART_SIZE || input.expectedLength > MAX_OBJECT_BYTES) {
      throw new TypeError('AWS_S3_MULTIPART_LENGTH_INVALID');
    }
    if (typeof input.contentType !== 'string' || input.contentType.length < 1 || input.contentType.length > 150 ||
        /[\r\n\u0000]/.test(input.contentType)) throw new TypeError('AWS_S3_MULTIPART_CONTENT_TYPE_INVALID');
    if (typeof input.checksumSha256 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(input.checksumSha256)) {
      throw new TypeError('AWS_S3_MULTIPART_CHECKSUM_INVALID');
    }
    if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{16,128}$/.test(input.idempotencyKey)) {
      throw new TypeError('AWS_S3_MULTIPART_IDEMPOTENCY_KEY_INVALID');
    }
    const partSize = input.partSizeBytes ?? DEFAULT_PART_SIZE;
    if (!Number.isSafeInteger(partSize) || partSize < MIN_PART_SIZE || partSize > MAX_PART_SIZE ||
        Math.ceil(input.expectedLength / partSize) > MAX_PARTS) throw new TypeError('AWS_S3_MULTIPART_PART_SIZE_INVALID');
  }
}
