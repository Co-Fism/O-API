import { S3Client } from '@aws-sdk/client-s3';
import { AwsS3Service } from './AwsS3Service.js';
import { AwsS3MultipartService } from './AwsS3MultipartService.js';
import { AwsTenantObjectStorageService } from './AwsTenantObjectStorageService.js';
import { AwsTenantRoleCredentialProvider, type TrustedTenantIdentity } from './AwsTenantRoleCredentialProvider.js';

export interface AwsTenantObjectStorageFactoryOptions {
  region: string;
  bucket: string;
  maxAttempts: number;
  requestTimeoutMs: number;
  maxTenantClients?: number;
}

/**
 * Bounded per-tenant S3 client cache. Entries are evicted only when idle; active
 * operations are allowed to finish before their underlying SDK client is destroyed.
 */
export class AwsTenantObjectStorageFactory {
  #entries = new Map<string, AwsTenantObjectStorageService>();
  #closed = false;
  #closePromise: Promise<void> | undefined;
  #maxTenantClients: number;
  #region: string;
  #bucket: string;
  #maxAttempts: number;
  #requestTimeoutMs: number;
  #credentials: AwsTenantRoleCredentialProvider;
  #resolveIdentity: () => TrustedTenantIdentity;

  constructor(
    options: AwsTenantObjectStorageFactoryOptions,
    credentials: AwsTenantRoleCredentialProvider,
    resolveIdentity: () => TrustedTenantIdentity,
  ) {
    if (!options || typeof options.region !== 'string' || !/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]$/.test(options.region)) {
      throw new TypeError('AWS_CONFIGURATION_INVALID');
    }
    if (typeof options.bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket) ||
        options.bucket.includes('..') || options.bucket.includes('.-') || options.bucket.includes('-.') ||
        /^\d{1,3}(?:\.\d{1,3}){3}$/.test(options.bucket)) throw new TypeError('AWS_S3_BUCKET_INVALID');
    if (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts < 1 || options.maxAttempts > 5 ||
        !Number.isSafeInteger(options.requestTimeoutMs) || options.requestTimeoutMs < 100 || options.requestTimeoutMs > 30_000) {
      throw new TypeError('AWS_TENANT_STORAGE_OPTIONS_INVALID');
    }
    this.#maxTenantClients = options.maxTenantClients ?? 1000;
    if (!Number.isSafeInteger(this.#maxTenantClients) || this.#maxTenantClients < 1 || this.#maxTenantClients > 10_000) {
      throw new TypeError('AWS_TENANT_STORAGE_CACHE_LIMIT_INVALID');
    }
    if (!credentials || typeof credentials.forTenant !== 'function') throw new TypeError('AWS_TENANT_CREDENTIAL_PROVIDER_REQUIRED');
    if (typeof resolveIdentity !== 'function') throw new TypeError('AWS_TENANT_IDENTITY_RESOLVER_REQUIRED');
    this.#region = options.region;
    this.#bucket = options.bucket;
    this.#maxAttempts = options.maxAttempts;
    this.#requestTimeoutMs = options.requestTimeoutMs;
    this.#credentials = credentials;
    this.#resolveIdentity = resolveIdentity;
  }

  forCurrentTenant(): AwsTenantObjectStorageService {
    if (this.#closed) throw new Error('AWS_TENANT_STORAGE_FACTORY_CLOSED');
    const identity = this.#resolveIdentity();
    const credentialProvider = this.#credentials.forTenant(identity);
    const tenantId = identity.tenantId;
    const cached = this.#entries.get(tenantId);
    if (cached) {
      if (cached.isClosing) throw new Error('AWS_TENANT_STORAGE_CLOSING');
      this.#entries.delete(tenantId);
      this.#entries.set(tenantId, cached);
      return cached;
    }

    if (this.#entries.size >= this.#maxTenantClients) {
      const idle = [...this.#entries.entries()].find(([, service]) => service.isIdle);
      if (!idle) throw new Error('AWS_TENANT_STORAGE_CAPACITY_EXCEEDED');
      this.#entries.delete(idle[0]);
      idle[1].close();
    }

    const client = new S3Client({
      region: this.#region,
      maxAttempts: this.#maxAttempts,
      credentials: credentialProvider,
    });
    let service: AwsTenantObjectStorageService;
    try {
      service = new AwsTenantObjectStorageService(
        identity,
        this.#bucket,
        new AwsS3Service(client, this.#requestTimeoutMs),
        new AwsS3MultipartService(client, this.#requestTimeoutMs),
        () => {
          try {
            client.destroy();
          } finally {
            if (this.#entries.get(tenantId) === service) this.#entries.delete(tenantId);
          }
        },
      );
    } catch (error) {
      client.destroy();
      throw error;
    }
    this.#entries.set(tenantId, service);
    return service;
  }

  async releaseCurrentTenant(): Promise<boolean> {
    if (this.#closed) throw new Error('AWS_TENANT_STORAGE_FACTORY_CLOSED');
    const identity = this.#resolveIdentity();
    const service = this.#entries.get(identity.tenantId);
    try {
      if (service) await service.close();
    } finally {
      await this.#credentials.clearTenant(identity);
    }
    return service !== undefined;
  }

  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise;
    this.#closed = true;
    const drains = [...this.#entries.values()].map(service => Promise.resolve().then(() => service.close()));
    this.#closePromise = Promise.allSettled(drains).then(async results => {
      await this.#credentials.clear();
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure) throw failure.reason;
    });
    return this.#closePromise;
  }

  get cachedTenantCount(): number {
    return this.#entries.size;
  }
}
