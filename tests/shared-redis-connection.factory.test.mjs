import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildRedisConnectionConfig } from '../src/Shared/Redis/RedisConnection.factory.ts';

test('parses Redis URL credentials, database and port into ioredis v6 options', () => {
  const { options } = buildRedisConnectionConfig({
    NODE_ENV: 'test',
    REDIS_URL: 'redis://app%3Auser:p%40ss%3Aword@redis.internal:6381/4',
  });

  assert.equal(options.host, 'redis.internal');
  assert.equal(options.port, 6381);
  assert.equal(options.username, 'app:user');
  assert.equal(options.password, 'p@ss:word');
  assert.equal(options.db, 4);
  assert.equal(options.tls, undefined);
});

test('enables verified TLS for rediss URLs and appends a private CA without dropping system roots', () => {
  const directory = mkdtempSync(join(tmpdir(), 'o-api-redis-ca-'));
  const caPath = join(directory, 'redis-ca.pem');
  writeFileSync(caPath, 'test-private-ca');

  try {
    const { options } = buildRedisConnectionConfig({
      NODE_ENV: 'production',
      REDIS_URL: 'rediss://default:secret@redis.internal:6380/2',
      REDIS_TLS_CA_FILE: caPath,
    });

    assert.equal(options.host, 'redis.internal');
    assert.equal(options.port, 6380);
    assert.equal(options.username, 'default');
    assert.equal(options.password, 'secret');
    assert.equal(options.db, 2);
    assert.ok(options.tls);
    assert.equal(options.tls.rejectUnauthorized, undefined);
    assert.ok(Array.isArray(options.tls.ca));
    assert.equal(options.tls.ca.at(-1)?.toString(), 'test-private-ca');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('requires TLS and authentication in production', () => {
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'production', REDIS_URL: 'redis://user:pass@redis.internal:6379' }),
    /must use rediss:\/\//,
  );
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'production', REDIS_URL: 'rediss://redis.internal:6379' }),
    /must include Redis authentication/,
  );
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'production', REDIS_HOST: 'redis.internal', REDIS_PORT: '6379' }),
    /requires REDIS_URL/,
  );
});

test('rejects ambiguous or malformed URL configuration instead of silently ignoring it', () => {
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'test', REDIS_URL: 'https://redis.internal:6379' }),
    /must use redis:\/\/ or rediss:\/\//,
  );
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'test', REDIS_URL: 'redis://redis.internal:6379/not-a-db' }),
    /database path/,
  );
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'test', REDIS_URL: 'redis://redis.internal:6379?tls=false' }),
    /query parameters and fragments are not supported/,
  );
  assert.throws(
    () => buildRedisConnectionConfig({ NODE_ENV: 'test', REDIS_URL: 'redis://redis.internal:6379', REDIS_TLS_CA_FILE: '/tmp/ca.pem' }),
    /only be used with a rediss:\/\//,
  );
});

test('preserves critical-client fail-fast and bounded retry policy', () => {
  const { options } = buildRedisConnectionConfig(
    { NODE_ENV: 'test', REDIS_URL: 'redis://redis.internal:6379' },
    { profile: 'critical', commandTimeoutMs: 1200, retryMaxMs: 900 },
  );

  assert.equal(options.enableOfflineQueue, false);
  assert.equal(options.autoResendUnfulfilledCommands, false);
  assert.equal(options.maxRetriesPerRequest, 1);
  assert.equal(options.connectTimeout, 5000);
  assert.equal(options.commandTimeout, 1200);
  assert.equal(options.retryStrategy?.(10), 900);
});
