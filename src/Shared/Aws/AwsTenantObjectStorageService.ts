import type { AwsS3Service } from './AwsS3Service.js';
import type { AwsS3MultipartService, AwsS3MultipartUploadInput, AwsS3MultipartUploadResult } from './AwsS3MultipartService.js';
import type { TrustedTenantIdentity } from './AwsTenantRoleCredentialProvider.js';

const TENANT_ID = /^tnt_[A-Za-z0-9_-]{8,80}$/;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Tenant-prefix facade. It never accepts a bucket or absolute object key from the caller.
 * IAM ABAC remains the enforcement boundary; this facade makes accidental cross-tenant
 * addressing harder and keeps the storage API independent from authentication internals.
 */
export class AwsTenantObjectStorageService {
  #prefix: string;
  #bucket: string;
  #objects: AwsS3Service;
  #multipart: AwsS3MultipartService;

  constructor(
    identity: TrustedTenantIdentity,
    bucket: string,
    objects: AwsS3Service,
    multipart: AwsS3MultipartService,
  ) {
    this.#bucket = bucket;
    this.#objects = objects;
    this.#multipart = multipart;
    if (!identity || identity.source !== 'verified-auth-context' || !TENANT_ID.test(identity.tenantId)) {
      throw new TypeError('AWS_TENANT_IDENTITY_UNTRUSTED');
    }
    if (typeof bucket !== 'string' || !BUCKET.test(bucket) || bucket.includes('..') || bucket.includes('.-') || bucket.includes('-.')) {
      throw new TypeError('AWS_S3_BUCKET_INVALID');
    }
    this.#prefix = 'tenants/' + identity.tenantId + '/';
  }

  putObject(input: {
    key: string; body: Uint8Array; contentType: string; checksumSha256?: string;
    ifNoneMatch?: '*';
  }) {
    return this.#objects.putObject({
      bucket: this.#bucket,
      key: this.objectKey(input.key),
      body: input.body,
      contentType: input.contentType,
      ...(input.checksumSha256 ? { checksumSha256: input.checksumSha256 } : {}),
      ...(input.ifNoneMatch ? { ifNoneMatch: input.ifNoneMatch } : {}),
    });
  }

  getObject(input: { key: string; versionId?: string; maxBytes?: number }) {
    return this.#objects.getObject({
      bucket: this.#bucket,
      key: this.objectKey(input.key),
      ...(input.versionId ? { versionId: input.versionId } : {}),
      ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
    });
  }

  headObject(input: { key: string; versionId?: string }) {
    return this.#objects.headObject({
      bucket: this.#bucket,
      key: this.objectKey(input.key),
      ...(input.versionId ? { versionId: input.versionId } : {}),
    });
  }

  getRetention(input: { key: string; versionId?: string }) {
    return this.#objects.getRetention({
      bucket: this.#bucket,
      key: this.objectKey(input.key),
      ...(input.versionId ? { versionId: input.versionId } : {}),
    });
  }

  uploadMultipart(input: Omit<AwsS3MultipartUploadInput, 'bucket' | 'key'> & { key: string }): Promise<AwsS3MultipartUploadResult> {
    return this.#multipart.upload({ ...input, bucket: this.#bucket, key: this.objectKey(input.key) });
  }

  async listObjectVersions(input: {
    prefix?: string; keyMarker?: string; versionIdMarker?: string; maxKeys?: number;
  }) {
    const relativePrefix = input.prefix === undefined ? '' : this.relativePath(input.prefix, true);
    const result = await this.#objects.listObjectVersions({
      bucket: this.#bucket,
      prefix: this.#prefix + relativePrefix,
      ...(input.keyMarker ? { keyMarker: this.objectKey(input.keyMarker) } : {}),
      ...(input.versionIdMarker ? { versionIdMarker: input.versionIdMarker } : {}),
      ...(input.maxKeys !== undefined ? { maxKeys: input.maxKeys } : {}),
    });
    const strip = (key: string) => {
      if (!key.startsWith(this.#prefix)) throw new Error('AWS_TENANT_OBJECT_NAMESPACE_VIOLATION');
      return key.slice(this.#prefix.length);
    };
    return {
      ...result,
      versions: result.versions.map(item => ({ ...item, key: strip(item.key) })),
      deleteMarkers: result.deleteMarkers.map(item => ({ ...item, key: strip(item.key) })),
      nextKeyMarker: result.nextKeyMarker ? strip(result.nextKeyMarker) : null,
    };
  }

  private objectKey(value: string): string {
    const relative = this.relativePath(value, false);
    const key = this.#prefix + relative;
    if (key.length > 1024) throw new TypeError('AWS_S3_OBJECT_KEY_INVALID');
    return key;
  }

  private relativePath(value: string, allowEmpty: boolean): string {
    if (typeof value !== 'string' || (!allowEmpty && value.length < 1) || value.length > 900 ||
        value.startsWith('/') || /[\u0000-\u001f\u007f]/.test(value) ||
        value.split('/').some(part => part === '..' || part === '.')) {
      throw new TypeError('AWS_TENANT_OBJECT_KEY_INVALID');
    }
    return value;
  }
}
