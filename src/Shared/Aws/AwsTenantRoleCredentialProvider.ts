import { createHash } from 'node:crypto';
import { executeAwsRequest } from './AwsRequestExecutor.js';

export interface TrustedTenantIdentity {
  /** Opaque identifier created by the authenticated host boundary, never copied from request input. */
  readonly tenantId: string;
  /** Marker set by the trusted authentication/authorization integration. */
  readonly source: 'verified-auth-context';
}

export interface AwsAssumeRoleRequest {
  RoleArn: string;
  RoleSessionName: string;
  DurationSeconds: number;
  Tags: [{ Key: 'tenantId'; Value: string }];
  TransitiveTagKeys: ['tenantId'];
  ExternalId?: string;
}

export interface AwsAssumedRoleCredentials {
  AccessKeyId: string;
  SecretAccessKey: string;
  SessionToken: string;
  Expiration: Date;
}

/** Adapter contract implemented by the host composition with AWS STS AssumeRoleCommand. */
export type AwsAssumeRoleOperation = (input: AwsAssumeRoleRequest, options: { abortSignal: AbortSignal }) => Promise<AwsAssumedRoleCredentials>;

export interface AwsStsCommandClient<TCommand> {
  send(command: TCommand, options: { abortSignal: AbortSignal }): Promise<unknown>;
}
export type AwsAssumeRoleCommandFactory<TCommand> = (input: AwsAssumeRoleRequest) => TCommand;

/** Adapts the real AWS SDK STSClient + AssumeRoleCommand without coupling the shared facade to SDK command types. */
export function createAwsStsAssumeRoleOperation<TCommand>(
  client: AwsStsCommandClient<TCommand>,
  commandFactory: AwsAssumeRoleCommandFactory<TCommand>,
): AwsAssumeRoleOperation {
  if (!client || typeof client.send !== 'function' || typeof commandFactory !== 'function') {
    throw new TypeError('AWS_STS_ADAPTER_INVALID');
  }
  return async (input, options) => {
    const response = await client.send(commandFactory(input), options) as {
      Credentials?: {
        AccessKeyId?: unknown;
        SecretAccessKey?: unknown;
        SessionToken?: unknown;
        Expiration?: unknown;
      };
    };
    const credentials = response?.Credentials;
    if (!credentials || typeof credentials.AccessKeyId !== 'string' ||
        typeof credentials.SecretAccessKey !== 'string' || typeof credentials.SessionToken !== 'string' ||
        !(credentials.Expiration instanceof Date)) {
      throw new Error('AWS_STS_ASSUME_ROLE_RESPONSE_INVALID');
    }
    return {
      AccessKeyId: credentials.AccessKeyId,
      SecretAccessKey: credentials.SecretAccessKey,
      SessionToken: credentials.SessionToken,
      Expiration: credentials.Expiration,
    };
  };
}
export type AwsCredentialProvider = () => Promise<{
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}>;

export interface AwsTenantRoleCredentialOptions {
  roleArn: string;
  durationSeconds?: number;
  externalId?: string;
  refreshSkewMs?: number;
  maxCacheEntries?: number;
  maxConcurrentAssumeRole?: number;
  assumeTimeoutMs?: number;
}

interface CacheEntry {
  credentials: AwsAssumedRoleCredentials;
}

/**
 * Creates short-lived, tenant-tagged credentials from a fixed role ARN.
 * The role ARN is deployment configuration, never request data. The caller must
 * obtain TrustedTenantIdentity from the verified host authentication boundary.
 */
export class AwsTenantRoleCredentialProvider {
  #cache = new Map<string, CacheEntry>();
  #inFlight = new Map<string, Promise<AwsAssumedRoleCredentials>>();
  #options: AwsTenantRoleCredentialOptions;
  #assumeRole: AwsAssumeRoleOperation;
  #now: () => number;
  #closed = false;
  private readonly durationSeconds: number;
  private readonly refreshSkewMs: number;
  private readonly maxCacheEntries: number;
  private readonly maxConcurrentAssumeRole: number;
  private readonly assumeTimeoutMs: number;

  constructor(
    options: AwsTenantRoleCredentialOptions,
    assumeRole: AwsAssumeRoleOperation,
    now: () => number = Date.now,
  ) {
    this.#options = options;
    this.#assumeRole = assumeRole;
    this.#now = now;
    if (!options || typeof options.roleArn !== 'string' ||
        !/^arn:[a-z0-9-]+:iam::\d{12}:role\/[A-Za-z0-9+=,.@_\/-]{1,512}$/.test(options.roleArn)) {
      throw new TypeError('AWS_TENANT_ROLE_ARN_INVALID');
    }
    this.durationSeconds = options.durationSeconds ?? 900;
    this.refreshSkewMs = options.refreshSkewMs ?? 60_000;
    this.maxCacheEntries = options.maxCacheEntries ?? 10_000;
    this.maxConcurrentAssumeRole = options.maxConcurrentAssumeRole ?? 50;
    this.assumeTimeoutMs = options.assumeTimeoutMs ?? 5_000;
    if (!Number.isSafeInteger(this.durationSeconds) || this.durationSeconds < 900 || this.durationSeconds > 3600 ||
        !Number.isSafeInteger(this.refreshSkewMs) || this.refreshSkewMs < 5_000 || this.refreshSkewMs > 300_000 ||
        !Number.isSafeInteger(this.maxCacheEntries) || this.maxCacheEntries < 1 || this.maxCacheEntries > 100_000 ||
        !Number.isSafeInteger(this.maxConcurrentAssumeRole) || this.maxConcurrentAssumeRole < 1 || this.maxConcurrentAssumeRole > 1_000 ||
        !Number.isSafeInteger(this.assumeTimeoutMs) || this.assumeTimeoutMs < 100 || this.assumeTimeoutMs > 30_000) {
      throw new TypeError('AWS_TENANT_ROLE_OPTIONS_INVALID');
    }
    if (options.externalId !== undefined &&
        (typeof options.externalId !== 'string' || options.externalId.length < 2 || options.externalId.length > 1224 ||
         /[\u0000-\u001f\u007f]/.test(options.externalId))) {
      throw new TypeError('AWS_TENANT_ROLE_EXTERNAL_ID_INVALID');
    }
    if (typeof assumeRole !== 'function') throw new TypeError('AWS_TENANT_ROLE_ASSUMER_REQUIRED');
  }

  forTenant(identity: TrustedTenantIdentity): AwsCredentialProvider {
    if (this.#closed) throw new Error('AWS_TENANT_CREDENTIAL_PROVIDER_CLOSED');
    this.assertTrustedIdentity(identity);
    const tenantId = identity.tenantId;
    return () => {
      if (this.#closed) throw new Error('AWS_TENANT_CREDENTIAL_PROVIDER_CLOSED');
      return this.getCredentials(tenantId);
    };
  }

  async clearTenant(identity: TrustedTenantIdentity): Promise<void> {
    if (this.#closed) return;
    this.assertTrustedIdentity(identity);
    const pending = this.#inFlight.get(identity.tenantId);
    if (pending) await Promise.allSettled([pending]);
    this.#inFlight.delete(identity.tenantId);
    this.#cache.delete(identity.tenantId);
  }

  async clear(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await Promise.allSettled([...this.#inFlight.values()]);
    this.#cache.clear();
    this.#inFlight.clear();
  }

  private async getCredentials(tenantId: string): Promise<{
    accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date;
  }> {
    if (this.#closed) throw new Error('AWS_TENANT_CREDENTIAL_PROVIDER_CLOSED');
    const cached = this.#cache.get(tenantId);
    if (cached && cached.credentials.Expiration.getTime() - this.#now() > this.refreshSkewMs) {
      // Refresh insertion order for bounded LRU eviction.
      this.#cache.delete(tenantId);
      this.#cache.set(tenantId, cached);
      return this.toProviderCredentials(cached.credentials);
    }
    let pending = this.#inFlight.get(tenantId);
    if (!pending) {
      if (this.#inFlight.size >= this.maxConcurrentAssumeRole) throw new Error('AWS_TENANT_ROLE_CAPACITY_EXCEEDED');
      pending = this.assume(tenantId);
      this.#inFlight.set(tenantId, pending);
    }
    try {
      const credentials = await pending;
      return this.toProviderCredentials(credentials);
    } finally {
      if (this.#inFlight.get(tenantId) === pending) this.#inFlight.delete(tenantId);
    }
  }

  private async assume(tenantId: string): Promise<AwsAssumedRoleCredentials> {
    const digest = createHash('sha256').update(tenantId, 'utf8').digest('hex').slice(0, 24);
    const credentials = await executeAwsRequest(signal => this.#assumeRole({
      RoleArn: this.#options.roleArn,
      RoleSessionName: 'oapi-tenant-' + digest,
      DurationSeconds: this.durationSeconds,
      Tags: [{ Key: 'tenantId', Value: tenantId }],
      TransitiveTagKeys: ['tenantId'],
      ...(this.#options.externalId ? { ExternalId: this.#options.externalId } : {}),
    }, { abortSignal: signal }), this.assumeTimeoutMs, 'AWS_STS_ASSUME_ROLE_TIMEOUT');
    if (!credentials || typeof credentials.AccessKeyId !== 'string' || credentials.AccessKeyId.length < 8 ||
        typeof credentials.SecretAccessKey !== 'string' || credentials.SecretAccessKey.length < 16 ||
        typeof credentials.SessionToken !== 'string' || credentials.SessionToken.length < 16 ||
        !(credentials.Expiration instanceof Date) || !Number.isFinite(credentials.Expiration.getTime()) ||
        credentials.Expiration.getTime() - this.#now() <= this.refreshSkewMs) {
      throw new Error('AWS_TENANT_ROLE_CREDENTIALS_INVALID');
    }
    this.#cache.delete(tenantId);
    this.#cache.set(tenantId, { credentials });
    while (this.#cache.size > this.maxCacheEntries) {
      const oldest = this.#cache.keys().next().value;
      if (oldest === undefined) break;
      this.#cache.delete(oldest);
    }
    return credentials;
  }

  private toProviderCredentials(credentials: AwsAssumedRoleCredentials) {
    return {
      accessKeyId: credentials.AccessKeyId,
      secretAccessKey: credentials.SecretAccessKey,
      sessionToken: credentials.SessionToken,
      expiration: new Date(credentials.Expiration.getTime()),
    };
  }

  private assertTrustedIdentity(identity: TrustedTenantIdentity): void {
    if (!identity || identity.source !== 'verified-auth-context' ||
        typeof identity.tenantId !== 'string' || !/^tnt_[A-Za-z0-9_-]{8,80}$/.test(identity.tenantId)) {
      throw new TypeError('AWS_TENANT_IDENTITY_UNTRUSTED');
    }
  }
}
