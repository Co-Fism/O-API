import test from 'node:test';
import assert from 'node:assert/strict';
import { ServiceUnavailableException } from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RedisCapacityLimiter } from '../src/Shared/Redis/RedisCapacityLimiter.service.ts';

function fakeRedis() {
  const values = new Map();
  return {
    values,
    async set(key, value, mode, ttl, nx) {
      assert.equal(mode, 'PX');
      assert.equal(nx, 'NX');
      if (values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    },
    async eval(script, keyCount, ...args) {
      if (script.includes('for i = 1, #KEYS do')) {
        const keys = args.slice(0, keyCount);
        const [token] = args.slice(keyCount);
        const slot = keys.findIndex(key => !values.has(key));
        if (slot < 0) return 0;
        values.set(keys[slot], token);
        return slot + 1;
      }
      const [key, token] = args;
      if (values.get(key) !== token) return 0;
      if (script.includes('PEXPIRE')) return 1;
      values.delete(key);
      return 1;
    },
  };
}

test('distributed capacity slots reject excess work without queueing and recover on release', async () => {
  const redis = fakeRedis();
  const limiter = new RedisCapacityLimiter(redis);
  const first = await limiter.acquire('test', 2, 3000);
  const second = await limiter.acquire('test', 2, 3000);
  assert.ok(first);
  assert.ok(second);
  assert.equal(await limiter.acquire('test', 2, 3000), null);

  await first.release();
  const third = await limiter.acquire('test', 2, 3000);
  assert.ok(third);
  await Promise.all([second.release(), third.release()]);
  assert.equal(redis.values.size, 0);
});

test('release cannot delete a slot that has been taken over by another lease token', async () => {
  const redis = fakeRedis();
  const limiter = new RedisCapacityLimiter(redis);
  const lease = await limiter.acquire('ownership', 1, 3000);
  assert.ok(lease);
  const key = [...redis.values.keys()][0];
  redis.values.set(key, 'new-owner-token');
  await lease.release();
  assert.equal(redis.values.get(key), 'new-owner-token');
  redis.values.clear();
});

test('Redis failure is fail-closed and never grants local fallback capacity', async () => {
  const redis = fakeRedis();
  redis.eval = async () => { throw new Error('redis unavailable'); };
  const limiter = new RedisCapacityLimiter(redis);
  await assert.rejects(
    () => limiter.acquire('test', 1, 3000),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
});

test('run releases capacity after success and after an operation error', async () => {
  const redis = fakeRedis();
  const limiter = new RedisCapacityLimiter(redis);
  assert.equal(await limiter.run('test', 1, async () => 'ok', 3000), 'ok');
  assert.equal(redis.values.size, 0);
  await assert.rejects(() => limiter.run('test', 1, async () => { throw new Error('failed'); }, 3000), /failed/);
  assert.equal(redis.values.size, 0);
});

test('heartbeat detects lease takeover and stops the operation', async () => {
  const redis = fakeRedis();
  const limiter = new RedisCapacityLimiter(redis);
  const lease = await limiter.acquire('test', 1, 1000);
  assert.ok(lease);
  const key = [...redis.values.keys()][0];
  redis.values.set(key, 'other-owner');
  await delay(1100);
  assert.throws(() => lease.assertActive(), error =>
    error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
  await lease.release();
  assert.equal(redis.values.get(key), 'other-owner');
});


test('independent API replicas share the same capacity slots through real Redis', { skip: !process.env.REDIS_URL }, async () => {
  const resource = 'integration-' + randomUUID();
  const clientA = new Redis(process.env.REDIS_URL);
  const clientB = new Redis(process.env.REDIS_URL);
  const limiterA = new RedisCapacityLimiter(clientA);
  const limiterB = new RedisCapacityLimiter(clientB);
  try {
    // Ensure both clients are connected to the same live Redis database before
    // testing the atomic reservation script.
    assert.equal(await clientA.ping(), 'PONG');
    assert.equal(await clientB.ping(), 'PONG');

    const first = await limiterA.acquire(resource, 1, 5000);
    if (!first) {
      const key = `oapi:capacity:${resource}:0`;
      const [value, ttl] = await Promise.all([clientA.get(key), clientA.pttl(key)]);
      assert.fail(`Redis returned no capacity for a fresh unique key; key=${key}, value=${String(value)}, ttl=${ttl}`);
    }
    assert.equal(await limiterB.acquire(resource, 1, 5000), null);
    await first.release();
    const afterRelease = await limiterB.acquire(resource, 1, 5000);
    assert.ok(afterRelease);
    await afterRelease.release();
  } finally {
    await Promise.all([clientA.quit(), clientB.quit()]);
  }
});
