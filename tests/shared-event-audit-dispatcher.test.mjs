import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MongoDomainEventDispatcher,
  NonRetryablePublishError,
  RetryablePublishError,
  calculateRetryDelayMs,
} from '../src/Shared/EventAudit/index.ts';

function makeClaim(attemptCount = 1) {
  const event = {
    eventId: '8d8f1e2e-4b42-4dcb-8f8a-8f3a4b0b2f11',
    operationId: 'a8c2d2c0-0c4d-4f95-b4c5-8e19b3b5d1f0',
    correlationId: 'request-1',
    module: 'Identity',
    eventName: 'User.LoginRecorded',
    schemaVersion: 1,
    occurredAt: new Date('2026-12-03T10:00:00.000Z'),
    payload: { userRef: 'user-1' },
    status: 'PROCESSING',
    createdAt: new Date(),
    availableAt: new Date(),
    attemptCount,
    leaseGeneration: attemptCount,
    leaseToken: 'lease-token',
    leaseUntil: new Date(Date.now() + 30_000),
    currentAttemptId: 'attempt-1',
    publishedAt: null,
    lastErrorCode: null,
    retention: {
      policyId: 'login-ttl', policyVersion: 1, mode: 'TTL',
      ttlSeconds: 86400, retentionScore: '10', legalHold: false,
      expiresAt: new Date(Date.now() + 86400_000),
    },
  };
  return { event, leaseToken: 'lease-token', leaseGeneration: attemptCount, attemptId: 'attempt-1' };
}

function makeOutbox(claims = [makeClaim()]) {
  const state = { claims: [...claims], acknowledged: [], rescheduled: [], failed: [] };
  return {
    state,
    async claimNext() { return state.claims.shift() ?? null; },
    async acknowledge(claim) { state.acknowledged.push(claim); return true; },
    async reschedule(claim, options) { state.rescheduled.push({ claim, options }); return true; },
    async markFailed(claim, errorCode) { state.failed.push({ claim, errorCode }); return true; },
    async append() { throw new Error('not used'); },
    async purgeExpiredPublished() { return 0; },
  };
}

test('full-jitter retry is bounded, capped and deterministic under injected randomness', () => {
  assert.equal(calculateRetryDelayMs(1, { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 }, () => 0), 0);
  assert.equal(calculateRetryDelayMs(2, { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 }, () => 0.5), 1000);
  assert.equal(calculateRetryDelayMs(4, { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 }, () => 0.999), 2498);
  assert.throws(() => calculateRetryDelayMs(5, { maxAttempts: 4, baseDelayMs: 1000, maxDelayMs: 2500 }), /Invalid/);
});

test('dispatcher acknowledges only after publisher confirms acceptance', async () => {
  const outbox = makeOutbox();
  const published = [];
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish(event, context) { published.push({ event, context }); },
  });
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'PUBLISHED');
  assert.equal(published.length, 1);
  assert.equal(published[0].event.eventId, '8d8f1e2e-4b42-4dcb-8f8a-8f3a4b0b2f11');
  assert.equal(published[0].context.attemptId, 'attempt-1');
  assert.equal(outbox.state.acknowledged.length, 1);
});

test('acknowledgement database failure is not misclassified as a publisher failure', async () => {
  const outbox = makeOutbox();
  outbox.acknowledge = async () => { throw new Error('MONGO_ACK_UNAVAILABLE'); };
  const dispatcher = new MongoDomainEventDispatcher(outbox, { async publish() {} });
  await assert.rejects(() => dispatcher.dispatchOne(), /MONGO_ACK_UNAVAILABLE/);
  assert.equal(outbox.state.rescheduled.length, 0,
    'an accepted transport publish must not be rescheduled as though publishing failed');
  assert.equal(outbox.state.failed.length, 0);
});

test('transient publish failures are durably rescheduled with bounded jitter', async () => {
  const outbox = makeOutbox();
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() { throw new RetryablePublishError('BROKER_UNAVAILABLE'); },
  }, { retryPolicy: { maxAttempts: 3, baseDelayMs: 1000, maxDelayMs: 5000 }, random: () => 0.5 });
  const before = Date.now();
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'RETRY_SCHEDULED');
  assert.equal(outbox.state.rescheduled.length, 1);
  assert.equal(outbox.state.rescheduled[0].options.errorCode, 'BROKER_UNAVAILABLE');
  assert.ok(outbox.state.rescheduled[0].options.availableAt.getTime() >= before + 500);
});

test('permanent publish failures go terminal without retry', async () => {
  const outbox = makeOutbox();
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() { throw new NonRetryablePublishError('INVALID_EVENT_SCHEMA'); },
  });
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'FAILED');
  assert.equal(outbox.state.failed[0].errorCode, 'INVALID_EVENT_SCHEMA');
  assert.equal(outbox.state.rescheduled.length, 0);
});

test('retry budget exhaustion is terminal and never silently requeued', async () => {
  const outbox = makeOutbox([makeClaim(3)]);
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() { throw new RetryablePublishError('BROKER_UNAVAILABLE'); },
  }, { retryPolicy: { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000 } });
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'FAILED');
  assert.equal(outbox.state.failed.length, 1);
  assert.equal(outbox.state.rescheduled.length, 0);
});

test('publish timeout aborts the publisher and schedules retry', async () => {
  const outbox = makeOutbox();
  let aborted = false;
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish(_event, context) {
      await new Promise(resolve => {
        context.signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
      });
    },
  }, { leaseMs: 2000, publishTimeoutMs: 10, retryPolicy: { maxAttempts: 2, baseDelayMs: 10, maxDelayMs: 100 }, random: () => 0 });
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'RETRY_SCHEDULED');
  assert.equal(aborted, true);
});

test('batch dispatcher enforces a hard event budget and bounded concurrency', async () => {
  const claims = Array.from({ length: 8 }, (_, index) => {
    const claim = makeClaim();
    claim.event.eventId = `8d8f1e2e-4b42-4dcb-8f8a-8f3a4b0b2f${String(index).padStart(2, '0')}`;
    claim.attemptId = `attempt-${index}`;
    return claim;
  });
  const outbox = makeOutbox(claims);
  let active = 0;
  let peak = 0;
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5));
      active--;
    },
  }, { concurrency: 2, maxEventsPerBatch: 3 });
  const outcomes = await dispatcher.runBatch();
  assert.equal(outcomes.length, 3);
  assert.equal(peak <= 2, true);
});

test('dispatcher persists reliability evidence before scheduling a failed delivery retry', async () => {
  const outbox = makeOutbox();
  const order = [];
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() { throw new RetryablePublishError('BROKER_UNAVAILABLE'); },
  }, {
    reliabilityRecorder: {
      async record(signal, occurrenceKey) {
        order.push(['record', signal.errorCode, occurrenceKey]);
      },
    },
    retryPolicy: { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000 },
  });
  const result = await dispatcher.dispatchOne();
  assert.equal(result.status, 'RETRY_SCHEDULED');
  assert.deepEqual(order, [['record', 'BROKER_UNAVAILABLE', 'attempt-1']]);
  assert.equal(outbox.state.rescheduled.length, 1);
});

test('dispatcher does not transition Outbox state when critical reliability recording fails', async () => {
  const outbox = makeOutbox();
  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish() { throw new RetryablePublishError('BROKER_UNAVAILABLE'); },
  }, {
    reliabilityRecorder: {
      async record() { throw new Error('RELIABILITY_STORE_UNAVAILABLE'); },
    },
    retryPolicy: { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000 },
  });
  await assert.rejects(() => dispatcher.dispatchOne(), /RELIABILITY_STORE_UNAVAILABLE/);
  assert.equal(outbox.state.rescheduled.length, 0);
  assert.equal(outbox.state.failed.length, 0);
});


test('batch drains sibling workers before propagating a persistence failure', async () => {
  const first = makeClaim();
  const second = makeClaim();
  first.event.eventId = 'event-blocked-publish';
  second.event.eventId = 'event-failing-ack';
  const outbox = makeOutbox([first, second]);
  let releaseBlockedPublish;
  let blockedPublishStarted = false;
  let batchSettled = false;
  const blockedPublish = new Promise(resolve => { releaseBlockedPublish = resolve; });

  outbox.acknowledge = async claim => {
    if (claim.event.eventId === 'event-failing-ack') {
      throw new Error('MONGO_ACK_UNAVAILABLE');
    }
    return true;
  };

  const dispatcher = new MongoDomainEventDispatcher(outbox, {
    async publish(event) {
      if (event.eventId === 'event-blocked-publish') {
        blockedPublishStarted = true;
        await blockedPublish;
      }
    },
  }, { concurrency: 2, maxEventsPerBatch: 2 });

  const batch = dispatcher.runBatch().finally(() => { batchSettled = true; });
  for (let attempt = 0; attempt < 20 && !blockedPublishStarted; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(blockedPublishStarted, true, 'one sibling must remain in-flight while the other fails');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(batchSettled, false,
    'runBatch must not reject while a sibling publish is still in-flight');

  releaseBlockedPublish();
  await assert.rejects(batch, /MONGO_ACK_UNAVAILABLE/);
  assert.equal(batchSettled, true);
});
