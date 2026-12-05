import assert from 'node:assert/strict';
import test from 'node:test';
import { RedisStreamDomainEventConsumerWorker } from '../src/Shared/EventAudit/Inbox/RedisStreamDomainEventConsumerWorker.ts';

const idleResult = {
  claimed: 0, read: 0, processed: 0, duplicates: 0,
  quarantined: 0, retrying: 0, ignored: 0,
};

test('consumer worker retries runtime failures with bounded backoff and stops cleanly', async () => {
  const controller = new AbortController();
  const failures = [];
  let calls = 0;
  const worker = new RedisStreamDomainEventConsumerWorker({
    async pollOnce() {
      calls++;
      if (calls === 1) {
        const error = new Error('sensitive backend details must not escape');
        error.name = 'RedisError';
        error.code = 'ECONNRESET';
        throw error;
      }
      controller.abort();
      return idleResult;
    },
  }, {
    baseErrorBackoffMs: 25,
    maxErrorBackoffMs: 100,
    random: () => 0.5,
    onError: failure => failures.push(failure),
  });

  await worker.run(controller.signal);
  assert.equal(calls, 2, 'the worker must retry after a transient runtime failure');
  assert.deepEqual(failures, [{
    errorName: 'RedisError',
    errorCode: 'ECONNRESET',
    consecutiveFailures: 1,
  }], 'runtime diagnostics must be normalized and must not expose raw exception messages');
});

test('consumer worker rejects overlapping run loops', async () => {
  const controller = new AbortController();
  let release;
  const poller = {
    pollOnce: () => new Promise(resolve => { release = resolve; }),
  };
  const worker = new RedisStreamDomainEventConsumerWorker(poller);
  const firstRun = worker.run(controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(
    worker.run(new AbortController().signal),
    /REDIS_CONSUMER_WORKER_ALREADY_RUNNING/,
  );
  controller.abort();
  release(idleResult);
  await firstRun;
});

test('consumer worker validates jitter bounds', () => {
  assert.throws(
    () => new RedisStreamDomainEventConsumerWorker({ pollOnce: async () => idleResult }, {
      baseErrorBackoffMs: 500,
      maxErrorBackoffMs: 100,
    }),
    /Invalid Redis consumer worker backoff/,
  );
  assert.throws(
    () => new RedisStreamDomainEventConsumerWorker({ pollOnce: async () => idleResult }, {
      random: () => 1,
    }),
    /Invalid Redis consumer worker backoff/,
  );
});
