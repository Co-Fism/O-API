import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import {
  createDomainEventEnvelope,
  MongoDomainEventOutboxStore,
  RedisStreamDomainEventPublisher,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const redisUrl = process.env.REDIS_URL;

async function waitForRedisReady(redis, timeoutMs = 10_000) {
  if (redis.status === 'ready') return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      redis.removeListener('ready', onReady);
      reject(new Error('Redis did not reach ready state before the integration-test deadline.'));
    }, timeoutMs);
    const onReady = () => {
      clearTimeout(timeout);
      resolve();
    };
    redis.once('ready', onReady);
  });
}

test('real Redis Stream acceptance survives worker process death before Mongo ACK and recovers at-least-once', {
  timeout: 30_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; this integration test must not silently skip');
  assert.ok(redisUrl, 'REDIS_URL is required; a real Redis service is part of this integration proof');
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i, 'refusing to run against a database not clearly named as a test database');

  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 20,
  }).asPromise();
  const redis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    retryStrategy: times => Math.min(times * 250, 3000),
  });
  redis.on('error', () => undefined);
  const store = new MongoDomainEventOutboxStore(connection);
  const tenantId = 'tenant-test-' + randomUUID();
  const streamKey = 'oapi:test:domain-events:' + randomUUID();
  const event = createDomainEventEnvelope({
    module: 'Reliability',
    eventName: 'Reliability.ProcessCrashAccepted',
    schemaVersion: 1,
    tenantId,
    payload: { proofId: randomUUID() },
  });
  const retention = {
    policyId: 'reliability-test-permanent',
    policyVersion: 1,
    mode: 'PERMANENT',
    ttlSeconds: null,
    retentionScore: '0',
    legalHold: false,
    expiresAt: null,
  };
  let child;

  try {
    await waitForRedisReady(redis);
    await redis.ping();
    await store.ensureIndexes();
    const session = await connection.startSession();
    try {
      await session.withTransaction(async () => {
        await store.append(event, retention, session);
      });
    } finally {
      await session.endSession();
    }

    // Run the actual Dispatcher and Redis Streams publisher in a separate OS
    // process. Its ACK method terminates the process synchronously, exactly
    // after publish() has returned and before MongoDB can acknowledge the claim.
    const childSource = `
      import mongoose from 'mongoose';
      import Redis from 'ioredis';
      import { MongoDomainEventOutboxStore } from './src/Shared/EventAudit/Persistence/MongoDomainEventOutboxStore.ts';
      import { MongoDomainEventDispatcher } from './src/Shared/EventAudit/Dispatcher/MongoDomainEventDispatcher.ts';
      import { RedisStreamDomainEventPublisher } from './src/Shared/EventAudit/Dispatcher/RedisStreamDomainEventPublisher.ts';

      const connection = await mongoose.createConnection(process.env.SELLER_APPLICATION_TEST_MONGO_URI, {
        serverSelectionTimeoutMS: 5000,
        maxPoolSize: 5,
      }).asPromise();
      const redis = new Redis(process.env.REDIS_URL, {
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 5000,
        retryStrategy: times => Math.min(times * 250, 3000),
      });
      redis.on('error', () => undefined);
      if (redis.status !== 'ready') await new Promise(resolve => redis.once('ready', resolve));
      await redis.ping();
      const store = new MongoDomainEventOutboxStore(connection);
      const crashingOutbox = new Proxy(store, {
        get(target, property) {
          if (property === 'acknowledge') {
            return async () => {
              process.exit(86);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      const publisher = new RedisStreamDomainEventPublisher(redis, ${JSON.stringify(streamKey)});
      const dispatcher = new MongoDomainEventDispatcher(crashingOutbox, publisher, {
        leaseMs: 3000,
        publishTimeoutMs: 1000,
        concurrency: 1,
        maxEventsPerBatch: 1,
      });
      await dispatcher.dispatchOne(${JSON.stringify(tenantId)});
      process.exit(87);
    `;

    child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let childStderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { childStderr += chunk; });
    const childExit = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Crash-window worker process did not terminate in time. ' + childStderr));
      }, 12_000);
      child.once('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timeout);
        resolve({ code, signal });
      });
    });

    assert.equal(childExit.code, 86, 'the worker must die at the deliberate post-publish/pre-ACK boundary: ' + childStderr);

    const firstEntries = await redis.xrange(streamKey, '-', '+');
    assert.equal(firstEntries.length, 1, 'Redis Streams must contain the accepted event before the first worker dies');
    const firstFields = Object.fromEntries(Array.from(
      { length: firstEntries[0][1].length / 2 },
      (_, index) => [firstEntries[0][1][index * 2], firstEntries[0][1][index * 2 + 1]],
    ));
    assert.equal(firstFields.eventId, event.eventId);
    assert.deepEqual(JSON.parse(firstFields.envelope), event);

    const firstAttempt = await connection.collection('shared_domain_event_delivery_attempts')
      .findOne({ eventId: event.eventId, attemptNumber: 1 });
    assert.ok(firstAttempt, 'the crashed process must have a durable STARTED attempt');
    assert.equal(firstAttempt.outcome, 'STARTED');

    // Wait for MongoDB's server-time lease to expire, then let a new worker
    // reclaim and republish the same immutable envelope with a new attemptId.
    const deadline = Date.now() + 10_000;
    let recovered = null;
    while (!recovered && Date.now() < deadline) {
      recovered = await store.claimNext({ tenantId, leaseMs: 5000, maxAttempts: 3 });
      if (!recovered) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(recovered, 'a replacement worker must reclaim the event after the crashed worker lease expires');
    assert.equal(recovered.event.eventId, event.eventId);
    assert.notEqual(recovered.attemptId, firstAttempt.attemptId);

    const previousAttempt = await connection.collection('shared_domain_event_delivery_attempts')
      .findOne({ attemptId: firstAttempt.attemptId });
    assert.equal(previousAttempt.outcome, 'ABANDONED', 'recovery must durably fence and abandon the crashed attempt');

    const publisher = new RedisStreamDomainEventPublisher(redis, streamKey);
    await publisher.publish(event, { attemptId: recovered.attemptId, signal: new AbortController().signal });
    assert.equal(await store.acknowledge(recovered), true, 'only the recovered lease owner may acknowledge the Outbox');

    const entries = await redis.xrange(streamKey, '-', '+');
    assert.equal(entries.length, 2, 'at-least-once recovery must republish after the ambiguous acceptance boundary');
    const deliveredEventIds = entries.map(entry => {
      const fields = Object.fromEntries(Array.from(
        { length: entry[1].length / 2 },
        (_, index) => [entry[1][index * 2], entry[1][index * 2 + 1]],
      ));
      assert.deepEqual(JSON.parse(fields.envelope), event, 'redelivery must preserve the complete immutable event envelope');
      return fields.eventId;
    });
    assert.deepEqual(deliveredEventIds, [event.eventId, event.eventId],
      'both broker deliveries must retain the same logical eventId');

    const finalAttempt = await connection.collection('shared_domain_event_delivery_attempts')
      .findOne({ attemptId: recovered.attemptId });
    assert.equal(finalAttempt.outcome, 'SUCCEEDED');
    assert.equal(await connection.collection('shared_domain_event_outbox')
      .countDocuments({ tenantId, eventId: event.eventId, status: 'PUBLISHED' }), 1);
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    await redis.del(streamKey).catch(() => undefined);
    await connection.collection('shared_domain_event_outbox').deleteMany({ tenantId }).catch(() => undefined);
    await connection.collection('shared_domain_event_delivery_attempts').deleteMany({ eventId: event.eventId }).catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
    await connection.close().catch(() => undefined);
  }
});
