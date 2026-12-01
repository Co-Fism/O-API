import test from 'node:test';
import assert from 'node:assert/strict';
import { StructuredLogService } from '../src/Shared/Monitoring/StructuredLog.service.ts';

class FakeRedis {
    values = new Map();
    expiresAt = new Map();
    counter = 0;
    fail = false;

    async set(key, value, mode, ttl, nx) {
        if (this.fail) throw new Error('redis unavailable');
        this.#expire(key);
        if (nx === 'NX' && this.values.has(key)) return null;
        this.values.set(key, value);
        if (mode === 'PX') this.expiresAt.set(key, Date.now() + Number(ttl));
        return 'OK';
    }

    async incr(key) {
        if (this.fail) throw new Error('redis unavailable');
        this.counter += 1;
        this.values.set(key, String(this.counter));
        return this.counter;
    }

    async eval(script, keyCount, ...args) {
        if (this.fail) throw new Error('redis unavailable');
        const keys = args.slice(0, keyCount);
        const argv = args.slice(keyCount);
        if (script.includes("redis.call('set'") && script.includes("redis.call('incr'")) {
            this.#expire(keys[0]);
            if (this.values.has(keys[0])) return 0;
            this.values.set(keys[0], argv[0]);
            this.expiresAt.set(keys[0], Date.now() + Number(argv[1]));
            this.counter += 1;
            this.values.set(keys[1], String(this.counter));
            return this.counter;
        }
        if (script.includes('pexpire')) {
            this.#expire(keys[0]);
            if (this.values.get(keys[0]) !== argv[0]) return 0;
            this.expiresAt.set(keys[0], Date.now() + Number(argv[1]));
            return 1;
        }
        if (script.includes('tonumber')) {
            this.#expire(keys[0]);
            return this.values.get(keys[0]) === argv[0]
                && Number(this.values.get(keys[1])) === Number(argv[1]) ? 1 : 0;
        }
        if (script.includes("redis.call('del'")) {
            this.#expire(keys[0]);
            if (this.values.get(keys[0]) !== argv[0]) return 0;
            this.values.delete(keys[0]);
            this.expiresAt.delete(keys[0]);
            return 1;
        }
        throw new Error('Unexpected Redis script');
    }

    forceExpire(key) {
        this.expiresAt.set(key, 0);
        this.#expire(key);
    }

    #expire(key) {
        const deadline = this.expiresAt.get(key);
        if (deadline !== undefined && deadline <= Date.now()) {
            this.values.delete(key);
            this.expiresAt.delete(key);
        }
    }
}

function createHarness(redis = new FakeRedis()) {
    const service = new StructuredLogService(
        { log() {}, warn() {}, error() {}, debug() {} },
        { get: () => ({}) },
        { get: () => undefined },
        redis,
    );
    return { service, redis };
}

const lock = (service, callback) => service.withMonitoringFileLock(callback);
const assertOwned = (service) => service.assertMonitoringLockOwnership();

test('serializes concurrent writers and issues unique increasing fencing tokens', async () => {
    const { service } = createHarness();
    let active = 0;
    let maxActive = 0;
    const tokens = [];
    await Promise.all(Array.from({ length: 12 }, () => lock(service, async (fence) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        tokens.push(fence);
        await new Promise((resolve) => setTimeout(resolve, 3));
        await assertOwned(service);
        active -= 1;
    })));
    assert.equal(maxActive, 1);
    assert.equal(new Set(tokens).size, 12);
    assert.deepEqual([...tokens].sort((a, b) => a - b), tokens);
});

test('rejects a stale owner after its lease expires and another writer acquires the lock', async () => {
    const { service, redis } = createHarness();
    let resumeOldOwner;
    let oldOwnerStarted;
    const started = new Promise((resolve) => { oldOwnerStarted = resolve; });
    const pauseOldOwner = new Promise((resolve) => { resumeOldOwner = resolve; });

    const oldOperation = lock(service, async () => {
        oldOwnerStarted();
        await pauseOldOwner;
        await assert.rejects(() => assertOwned(service), /ownership|fencing token|lease/i);
    });

    await started;
    redis.forceExpire('o-api:monitoring:evidence:lock');

    let newFence = 0;
    await lock(service, async (fence) => {
        newFence = fence;
        await assertOwned(service);
    });
    resumeOldOwner();
    await oldOperation;
    assert.equal(newFence, 2);
});

test('an old owner cannot release a newer owner lock', async () => {
    const { service, redis } = createHarness();
    let resumeOldOwner;
    let oldOwnerStarted;
    const started = new Promise((resolve) => { oldOwnerStarted = resolve; });
    const pauseOldOwner = new Promise((resolve) => { resumeOldOwner = resolve; });

    const oldOperation = lock(service, async () => {
        oldOwnerStarted();
        await pauseOldOwner;
    });
    await started;
    redis.forceExpire('o-api:monitoring:evidence:lock');

    let newOwnerActive = false;
    let resumeNewOwner;
    const pauseNewOwner = new Promise((resolve) => { resumeNewOwner = resolve; });
    const newOperation = lock(service, async () => {
        newOwnerActive = true;
        await pauseNewOwner;
        await assertOwned(service);
    });
    while (!newOwnerActive) await new Promise((resolve) => setTimeout(resolve, 1));

    resumeOldOwner();
    await oldOperation;
    assert.equal(redis.values.get('o-api:monitoring:evidence:lock') !== undefined, true);
    resumeNewOwner();
    await newOperation;
});

test('fails closed when Redis is unavailable', async () => {
    const { service, redis } = createHarness();
    redis.fail = true;
    await assert.rejects(() => lock(service, async () => {
        assert.fail('operation must not run without Redis');
    }), /redis unavailable/);
});

test('isolates fencing context between concurrent async execution contexts', async () => {
    const { service } = createHarness();
    const seen = [];
    await Promise.all(Array.from({ length: 5 }, () => lock(service, async (fence) => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        await assertOwned(service);
        seen.push(fence);
    })));
    assert.equal(new Set(seen).size, 5);
});


test('bounds monitoring persistence queue and drops newest samples under backpressure', async () => {
    const redis = new FakeRedis();
    const service = new StructuredLogService(
        { log() {}, warn() {}, error() {}, debug() {} },
        { get: () => ({}) },
        { get: (key) => key === 'INFRA_MONITOR_QUEUE_CAPACITY' ? 1 : undefined },
        redis,
    );
    // Keep the first writer waiting on a lease held by another owner.
    redis.values.set('o-api:monitoring:evidence:lock', 'other-owner');
    await service.recordMonitoringSample({ observedAt: new Date().toISOString() });
    await service.recordMonitoringSample({ observedAt: new Date().toISOString() });
    assert.equal(service.monitoringQueueDepth, 1);
    assert.equal(service.monitoringDroppedSamples, 1);
});
