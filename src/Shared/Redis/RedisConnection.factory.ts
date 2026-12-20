import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { rootCertificates } from 'node:tls';
import { Redis, type RedisOptions } from 'ioredis';

export type RedisConnectionProfile = 'standard' | 'critical';
export interface RedisClientPolicy {
  readonly profile?: RedisConnectionProfile;
  readonly commandTimeoutMs?: number;
  readonly retryMaxMs?: number;
}
export interface RedisConnectionConfig {
  readonly endpoint?: string;
  readonly options: RedisOptions;
}

/** Shared Redis endpoint parser. Production is TLS-only and requires authentication. */
export function buildRedisConnectionConfig(env: NodeJS.ProcessEnv = process.env, policy: RedisClientPolicy = {}): RedisConnectionConfig {
  const endpoint = env.REDIS_URL?.trim() || undefined;
  const profile = policy.profile ?? 'standard';
  let options: RedisOptions = {};

  if (endpoint) {
    let parsed: URL;
    try { parsed = new URL(endpoint); }
    catch { throw new TypeError('REDIS_URL must be a valid Redis connection URL.'); }
    if (!['redis:', 'rediss:'].includes(parsed.protocol) || !parsed.hostname) {
      throw new TypeError('REDIS_URL must use redis:// or rediss:// and include a host.');
    }
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'rediss:') {
      throw new TypeError('Production Redis connections must use rediss:// TLS.');
    }
    if (env.NODE_ENV === 'production' && !parsed.password) {
      throw new TypeError('Production REDIS_URL must include Redis authentication credentials.');
    }
    const caFile = env.REDIS_TLS_CA_FILE?.trim();
    if (caFile) {
      if (parsed.protocol !== 'rediss:') throw new TypeError('REDIS_TLS_CA_FILE can only be used with a rediss:// endpoint.');
      if (!isAbsolute(caFile)) throw new TypeError('REDIS_TLS_CA_FILE must be an absolute path.');
      // Preserve system roots and add the deployment's private CA; verification stays enabled.
      options = { tls: { ca: [...rootCertificates, readFileSync(caFile)] } };
    }
  } else {
    if (env.NODE_ENV === 'production') {
      throw new TypeError('Production requires REDIS_URL with rediss:// TLS and authentication.');
    }
    const host = env.REDIS_HOST?.trim() || 'localhost';
    const rawPort = env.REDIS_PORT?.trim() || '6379';
    const port = Number(rawPort);
    if (!host || !/^\d+$/.test(rawPort) || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new TypeError('REDIS_HOST and REDIS_PORT must identify a valid Redis endpoint.');
    }
    if (env.REDIS_TLS_CA_FILE?.trim()) throw new TypeError('REDIS_TLS_CA_FILE requires REDIS_URL with rediss://.');
    options = { host, port };
  }

  if (profile === 'critical') {
    options = {
      ...options,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 5000,
      commandTimeout: policy.commandTimeoutMs ?? 3000,
      retryStrategy: (times: number) => Math.min(times * 250, policy.retryMaxMs ?? 2000),
    };
  }
  return { ...(endpoint ? { endpoint } : {}), options };
}

/** Creates a Redis client without exposing credentials in application logs. */
export function createRedisClient(policy: RedisClientPolicy = {}, env: NodeJS.ProcessEnv = process.env): Redis {
  const config = buildRedisConnectionConfig(env, policy);
  return config.endpoint ? new Redis(config.endpoint, config.options) : new Redis(config.options);
}
