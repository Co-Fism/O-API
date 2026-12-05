import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { z } from 'zod';
import {
  createDomainEventEnvelope,
  DomainEventSchemaRegistry,
  SharedMongoDomainEventInboxService,
  RedisStreamDomainEventConsumer,
} from '../src/Shared/EventAudit/index.ts';

const mongoUri = process.env.SELLER_APPLICATION_TEST_MONGO_URI;
const redisUrl = process.env.REDIS_URL;

async function activateSharedInboxConsumer(inbox, consumerName) {
  await inbox.transitionConsumerCutover({
    consumerName, expectedMode: 'LEGACY', expectedGeneration: 0, nextMode: 'QUIESCED',
    actor: 'integration-test', reason: 'prepare isolated Shared Inbox consumer',
    reconciliationEvidence: 'fixture:isolated-consumer-test',
  });
  await inbox.transitionConsumerCutover({
    consumerName, expectedMode: 'QUIESCED', expectedGeneration: 1, nextMode: 'SHARED',
    actor: 'integration-test', reason: 'activate isolated Shared Inbox consumer',
    reconciliationEvidence: 'fixture:isolated-consumer-test',
  });
}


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

function inboxPolicy(consumerName) {
  return {
    policyId: 'consumer-test-' + consumerName.slice(-12),
    policyVersion: 1,
    retention: { mode: 'PERMANENT' },
    requireTenantId: false,
    maxEnvelopeBytes: 64 * 1024,
    admissionWindowSeconds: 60,
    maxEventsPerWindow: 100,
    maxEventsPerTenantWindow: 20,
    maxStoredReceipts: 100,
    maxStoredReceiptsPerTenant: 20,
  };
}

function makeEvent(eventName, effectKey) {
  return createDomainEventEnvelope({
    module: 'ConsumerTest',
    eventName,
    schemaVersion: 1,
    tenantId: 'consumer-test-tenant',
    payload: { effectKey },
  });
}

async function wait(ms) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

test('Redis Streams consumer commits Inbox effects before ACK, deduplicates, recovers PEL and quarantines exhausted deliveries', {
  timeout: 30_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; this integration test must not silently skip');
  assert.ok(redisUrl, 'REDIS_URL is required; a real Redis service is part of this integration proof');
  const databaseName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(databaseName, /(^|_)test($|_)/i,
    'refusing to run against a database not clearly named as a test database');

  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    maxPoolSize: 30,
  }).asPromise();
  const redis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    retryStrategy: times => Math.min(times * 250, 3000),
  });
  redis.on('error', () => undefined);

  const suffix = randomUUID();
  const consumerName = 'consumer-test-' + suffix;
  const streamKey = 'oapi:test:consumer:' + suffix;
  const quarantineStreamKey = 'oapi:test:quarantine:' + suffix;
  const effects = connection.db.collection('shared_domain_event_consumer_test_effects');
  const receipts = connection.db.collection('shared_domain_event_inbox');
  const registry = new DomainEventSchemaRegistry();
  const payloadSchema = z.object({ effectKey: z.string().min(1) }).strict();
  const retentionPolicy = {
    policyId: 'consumer-test-events',
    policyVersion: 1,
    mode: 'PERMANENT',
    retentionScore: '100',
  };
  registry.register('Consumer.Test', 1, payloadSchema, { retentionPolicy });
  registry.register('Consumer.Other', 1, payloadSchema, { retentionPolicy });

  const inbox = new SharedMongoDomainEventInboxService(connection);
  let failOnceKey = 'effect:retry-once:' + suffix;
  const alwaysFailKey = 'effect:retry-exhausted:' + suffix;
  let failedOnce = false;
  const handler = {
    async apply(event, session) {
      if (event.payload.effectKey === failOnceKey && !failedOnce) {
        failedOnce = true;
        throw new Error('CONSUMER_TEST_TRANSIENT_FAILURE');
      }
      if (event.payload.effectKey === alwaysFailKey) {
        throw new Error('CONSUMER_TEST_RETRYABLE_FAILURE');
      }
      await effects.insertOne({
        _id: event.payload.effectKey,
        eventId: event.eventId,
      }, { session });
    },
  };

  let failNextAck = false;
  let lastReadRaw = null;
  const consumerRedis = {
    async call(...args) {
      if (failNextAck && args[0] === 'XACK') {
        failNextAck = false;
        throw new Error('CONSUMER_TEST_ACK_INTERRUPTED');
      }
      const result = await redis.call(...args);
      if (args[0] === 'XREADGROUP') lastReadRaw = result;
      return result;
    },
  };
  const consumer = new RedisStreamDomainEventConsumer(consumerRedis, inbox, registry, handler, {
    consumerName,
    policy: inboxPolicy(consumerName),
    supportedEventNames: ['Consumer.Test'],
    streamKey,
    quarantineStreamKey,
    batchSize: 10,
    concurrency: 2,
    blockMs: 5,
    claimIdleMs: 1000,
    maxDeliveryAttempts: 2,
  });

  try {
    await waitForRedisReady(redis);
    await redis.ping();
    await inbox.onModuleInit();
    await activateSharedInboxConsumer(inbox, consumerName);

    const first = makeEvent('Consumer.Test', 'effect:duplicate:' + suffix);
    await redis.xadd(streamKey, '*', 'eventId', first.eventId, 'envelope', JSON.stringify(first));
    const firstPoll = await consumer.pollOnce();
    assert.equal(firstPoll.processed, 1, 'first delivery must process successfully: ' + JSON.stringify({ poll: firstPoll, raw: lastReadRaw }));
    assert.equal(await effects.countDocuments({ _id: first.payload.effectKey }), 1);
    assert.equal(await receipts.countDocuments({ consumerName, eventId: first.eventId, status: 'PROCESSED' }), 1);

    await redis.xadd(streamKey, '*', 'eventId', first.eventId, 'envelope', JSON.stringify(first));
    const duplicatePoll = await consumer.pollOnce();
    assert.equal(duplicatePoll.duplicates, 1);
    assert.equal(await effects.countDocuments({ _id: first.payload.effectKey }), 1,
      'duplicate stream delivery must not repeat MongoDB-local effects');

    const unrelated = makeEvent('Consumer.Other', 'effect:unrelated:' + suffix);
    await redis.xadd(streamKey, '*', 'eventId', unrelated.eventId, 'envelope', JSON.stringify(unrelated));
    const ignoredPoll = await consumer.pollOnce();
    assert.equal(ignoredPoll.ignored, 1);
    assert.equal(await receipts.countDocuments({ consumerName, eventId: unrelated.eventId }), 0,
      'events outside the explicit subscription must be acknowledged without creating receipts or poison records');

    const retry = makeEvent('Consumer.Test', failOnceKey);
    await redis.xadd(streamKey, '*', 'eventId', retry.eventId, 'envelope', JSON.stringify(retry));
    const failedPoll = await consumer.pollOnce();
    assert.equal(failedPoll.retrying, 1);
    assert.equal(await receipts.countDocuments({ consumerName, eventId: retry.eventId }), 0,
      'a failed local transaction must not leave a receipt');

    await wait(1100);
    const recoveredPoll = await consumer.pollOnce();
    assert.equal(recoveredPoll.claimed, 1, 'XAUTOCLAIM must recover the abandoned pending entry');
    assert.equal(recoveredPoll.processed, 1);
    assert.equal(await effects.countDocuments({ _id: failOnceKey }), 1);
    assert.equal(await receipts.countDocuments({ consumerName, eventId: retry.eventId, status: 'PROCESSED' }), 1);

    const ackRecoveryKey = 'effect:ack-recovery:' + suffix;
    const ackRecovery = makeEvent('Consumer.Test', ackRecoveryKey);
    await redis.xadd(streamKey, '*', 'eventId', ackRecovery.eventId, 'envelope', JSON.stringify(ackRecovery));
    failNextAck = true;
    const committedBeforeAckFailure = await consumer.pollOnce();
    assert.equal(committedBeforeAckFailure.retrying, 1);
    assert.equal(await effects.countDocuments({ _id: ackRecoveryKey }), 1);
    assert.equal(await receipts.countDocuments({ consumerName, eventId: ackRecovery.eventId, status: 'PROCESSED' }), 1,
      'MongoDB effects and receipt must remain committed when Redis ACK fails');

    await wait(1100);
    const duplicateAfterAckRecovery = await consumer.pollOnce();
    assert.equal(duplicateAfterAckRecovery.claimed, 1);
    assert.equal(duplicateAfterAckRecovery.duplicates, 1);
    assert.equal(await effects.countDocuments({ _id: ackRecoveryKey }), 1,
      'recovery after ACK failure must not repeat committed business effects');

    const exhausted = makeEvent('Consumer.Test', alwaysFailKey);
    await redis.xadd(streamKey, '*', 'eventId', exhausted.eventId, 'envelope', JSON.stringify(exhausted));
    const firstExhaustionPoll = await consumer.pollOnce();
    assert.equal(firstExhaustionPoll.retrying, 1);

    await wait(1100);
    const quarantinePoll = await consumer.pollOnce();
    assert.equal(quarantinePoll.claimed, 1);
    assert.equal(quarantinePoll.quarantined, 1);

    const quarantineEntries = await redis.xrange(quarantineStreamKey, '-', '+');
    assert.equal(quarantineEntries.length, 1);
    const quarantineFields = Object.fromEntries(Array.from(
      { length: quarantineEntries[0][1].length / 2 },
      (_, index) => [
        quarantineEntries[0][1][index * 2],
        quarantineEntries[0][1][index * 2 + 1],
      ],
    ));
    assert.equal(quarantineFields.consumerName, consumerName);
    assert.equal(quarantineFields.sourceStream, streamKey);
    assert.equal(quarantineFields.errorCode, 'DELIVERY_ATTEMPTS_EXHAUSTED');
    assert.equal(quarantineFields.eventId, exhausted.eventId);
    assert.equal(quarantineFields.envelope, undefined,
      'quarantine must not duplicate potentially sensitive event payloads');

    const pendingSummary = await redis.call('XPENDING', streamKey, consumerName);
    assert.equal(Number(pendingSummary[0]), 0,
      'successfully processed and quarantined entries must leave no pending work');
  } finally {
    await redis.del(streamKey, quarantineStreamKey).catch(() => undefined);
    await receipts.deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_state').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_audit').deleteMany({ consumerName }).catch(() => undefined);
    await connection.db.collection('shared_domain_event_inbox_admission')
      .deleteMany({ consumerName }).catch(() => undefined);
    await connection.db.collection('shared_domain_event_inbox_capacity')
      .deleteMany({ consumerName }).catch(() => undefined);
    await effects.deleteMany({ _id: { $regex: suffix } }).catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
    await connection.close().catch(() => undefined);
  }
});
