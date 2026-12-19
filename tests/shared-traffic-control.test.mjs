import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { HttpException, HttpStatus, ServiceUnavailableException } from '@nestjs/common';
import { TrafficControlEngine } from '../src/Shared/TrafficControl/TrafficControlEngine.service.ts';
import { TrafficControlPolicyRegistry } from '../src/Shared/TrafficControl/TrafficControlPolicyRegistry.service.ts';

function fakeRedis() {
  const values = new Map();
  const expiries = new Map();
  const redis = new EventEmitter();
  Object.assign(redis, {
    status: 'ready',
    async eval(_script, keyCount, ...args) {
      const keys = args.slice(0, keyCount);
      const params = args.slice(keyCount);
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        const limit = Number(params[index * 2]);
        const current = values.get(key) ?? 0;
        if (current >= limit) return [0, expiries.get(key) ?? Number(params[index * 2 + 1])];
      }
      let retry = 0;
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        values.set(key, (values.get(key) ?? 0) + 1);
        expiries.set(key, Number(params[index * 2 + 1]));
        retry = Math.max(retry, expiries.get(key));
      }
      return [1, retry];
    },
  });
  return redis;
}

function createEngine(redis = fakeRedis()) {
  const registry = new TrafficControlPolicyRegistry();
  return { engine: new TrafficControlEngine(redis, registry), registry, redis };
}

test('central default policies allow the configured request budget and reject the next request', async () => {
  const { engine } = createEngine();
  for (let index = 0; index < 10; index += 1) {
    await engine.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.10' });
  }
  await assert.rejects(
    () => engine.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.10' }),
    error => error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
  );
});

test('server-scoped budgets are isolated by server identity', async () => {
  const { engine, redis } = createEngine();
  const original = process.env.TRAFFIC_CONTROL_SERVER_ID;
  try {
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'server-a';
    const serverA = new TrafficControlEngine(redis, new TrafficControlPolicyRegistry());
    process.env.TRAFFIC_CONTROL_SERVER_ID = 'server-b';
    const serverB = new TrafficControlEngine(redis, new TrafficControlPolicyRegistry());
    for (let index = 0; index < 10; index += 1) {
      await serverA.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' });
    }
    await assert.rejects(() => serverA.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' }), error => error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS);
    await serverB.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.11' });
    assert.ok(engine);
  } finally {
    if (original === undefined) delete process.env.TRAFFIC_CONTROL_SERVER_ID;
    else process.env.TRAFFIC_CONTROL_SERVER_ID = original;
  }
});

test('Redis outage fails closed and never falls back to process-local counters', async () => {
  const redis = fakeRedis();
  redis.status = 'reconnecting';
  const { engine } = createEngine(redis);
  await assert.rejects(
    () => engine.assertAllowed({ module: 'address', operation: 'create', ip: '192.0.2.12' }),
    error => error instanceof ServiceUnavailableException && error.getStatus() === 503,
  );
});

test('policy replacement is versioned, validated and rejects stale updates', () => {
  const registry = new TrafficControlPolicyRegistry();
  const version = registry.replacePolicies([{
    id: 'address-create-v1',
    module: 'address',
    operation: 'create',
    enabled: true,
    scope: 'server',
    subject: 'actor',
    windows: [{ limit: 3, windowMs: 60_000 }],
  }, {
    id: 'fallback-http-v1',
    module: '*',
    operation: '*',
    enabled: true,
    scope: 'server',
    subject: 'ip',
    windows: [{ limit: 10, windowMs: 1_000 }],
  }], 1);
  assert.equal(version, 2);
  assert.equal(registry.resolve('address', 'create')[0].id, 'address-create-v1');
  assert.throws(() => registry.replacePolicies([], 1), /version conflict/i);
  assert.throws(() => registry.replacePolicies([{
    id: 'address-only-v1', module: 'address', operation: 'create', enabled: true,
    scope: 'server', subject: 'actor', windows: [{ limit: 3, windowMs: 60_000 }],
  }], 2), /catch-all/i);
});

test('invalid policy scope and subject values are rejected', () => {
  const registry = new TrafficControlPolicyRegistry();
  const catchAll = { id: 'fallback-v1', module: '*', operation: '*', enabled: true, scope: 'server', subject: 'ip', windows: [{ limit: 10, windowMs: 1_000 }] };
  assert.throws(() => registry.replacePolicies([{ ...catchAll, scope: 'local' }], 1), /incomplete/i);
  assert.throws(() => registry.replacePolicies([{ ...catchAll, subject: 'tenant' }], 1), /incomplete/i);
});

test('internal module operations use the same central engine', async () => {
  let invoked = false;
  const { engine } = createEngine();
  const result = await engine.execute(
    { module: 'order', operation: 'create', actorId: 'user-1', ip: '192.0.2.13' },
    async () => { invoked = true; return 'created'; },
  );
  assert.equal(result, 'created');
  assert.equal(invoked, true);
});
