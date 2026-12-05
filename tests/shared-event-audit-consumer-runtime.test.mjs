import assert from 'node:assert/strict';
import test from 'node:test';
import { RedisStreamDomainEventConsumerWorker } from '../src/Shared/EventAudit/Inbox/RedisStreamDomainEventConsumerWorker.ts';
import { SharedEventInboxWorkerRuntime } from '../src/Shared/EventAudit/Inbox/SharedEventInboxWorkerRuntime.ts';

const idleResult = {
  claimed: 0, read: 0, processed: 0, duplicates: 0,
  quarantined: 0, retrying: 0, ignored: 0,
};

test('consumer worker keeps retrying when reliability persistence is unavailable', async () => {
  const controller = new AbortController();
  const failures = [];
  let calls = 0;
  const worker = new RedisStreamDomainEventConsumerWorker({
    async pollOnce() {
      calls++;
      if (calls === 1) {
        const error = new Error('redis unavailable');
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
    reliabilityRecorder: {
      async record() {
        const error = new Error('mongo unavailable');
        error.code = 'MONGO_UNAVAILABLE';
        throw error;
      },
    },
    onError: failure => failures.push(failure),
  });

  await worker.run(controller.signal);
  assert.equal(calls, 2, 'recorder failure must not terminate the supervised poll loop');
  assert.deepEqual(failures.map(item => item.errorCode), ['MONGO_UNAVAILABLE', 'ECONNRESET']);
});

test('worker runtime starts only explicitly registered workers and awaits graceful shutdown', async () => {
  const runtime = new SharedEventInboxWorkerRuntime();
  let started = 0;
  let finished = false;
  runtime.register({
    async run(signal) {
      started++;
      await new Promise(resolve => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, { once: true });
      });
      finished = true;
    },
  });

  runtime.onModuleInit();
  assert.equal(started, 1);
  await runtime.onModuleDestroy();
  assert.equal(finished, true, 'shutdown must await the in-flight worker');
  assert.throws(() => runtime.register({ run: async () => undefined }), /ALREADY_STARTED/);
});

test('worker runtime does not activate consumers when no workers are registered', async () => {
  const runtime = new SharedEventInboxWorkerRuntime();
  runtime.onModuleInit();
  await runtime.onModuleDestroy();
});
