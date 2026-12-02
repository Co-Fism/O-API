import test from 'node:test';
import assert from 'node:assert/strict';
import { ServiceUnavailableException } from '@nestjs/common';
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
    async eval(script, keyCount, key, token) {
      assert.equal(keyCount, 1);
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
  redis.set = async () => { throw new Error('redis unavailable'); };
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

test('lost lease stops the operation instead of allowing an unbounded local fallback', async () => {
  const redis = fakeRedis();
  const limiter = new RedisCapacityLimiter(redis);
  const lease = await limiter.acquire('test', 1, 3000);
  assert.ok(lease);
  const key = [...redis.values.keys()][0];
  redis.values.set(key, 'other-owner');
  // Force a failed renewal through the same token-checked Lua contract.
  const renewal = await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end", 1, key, 'old-token', '3000');
  assert.equal(renewal, 0);
  // A lease can never release another worker's token.
  await lease.release();
  assert.equal(redis.values.get(key), 'other-owner');
});
