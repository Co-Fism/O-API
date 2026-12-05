import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { z } from 'zod';
import {
  createDomainEventEnvelope,
  DomainEventSchemaRegistry,
  RedisStreamDomainEventConsumer,
  SharedMongoDomainEventInboxService,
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


function policy(name) {
  return {
    policyId: 'fault-' + name.slice(-12),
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

function eventSchema() {
  const registry = new DomainEventSchemaRegistry();
  registry.register('Fault.InboxCommitBeforeAck', 1,
    z.object({ effectKey: z.string().min(1) }).strict(),
    { retentionPolicy: {
      policyId: 'fault-injection-permanent', policyVersion: 1,
      mode: 'PERMANENT', retentionScore: '100',
    } });
  return registry;
}

async function connectRedis() {
  const redis = new Redis(redisUrl, {
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    retryStrategy: times => Math.min(times * 250, 3000),
  });
  redis.on('error', () => undefined);
  if (redis.status !== 'ready') {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Redis readiness timeout')), 10_000);
      redis.once('ready', () => { clearTimeout(timer); resolve(); });
    });
  }
  await redis.ping();
  return redis;
}

test('consumer process death after MongoDB commit but before XACK recovers as duplicate without repeating effects', {
  timeout: 35_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  assert.ok(redisUrl, 'REDIS_URL is required; no silent skip');
  const dbName = new URL(mongoUri).pathname.replace(/^\//, '');
  assert.match(dbName, /(^|_)test($|_)/i, 'refusing non-test database');

  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000, maxPoolSize: 20,
  }).asPromise();
  const redis = await connectRedis();
  const suffix = randomUUID();
  const consumerName = 'fault-consumer-' + suffix;
  const groupName = consumerName;
  const streamKey = 'oapi:test:fault-stream:' + suffix;
  const quarantineKey = 'oapi:test:fault-quarantine:' + suffix;
  const effectKey = 'fault-effect:' + suffix;
  const receipts = connection.collection('shared_domain_event_inbox');
  const effects = connection.collection('shared_domain_event_consumer_fault_effects');
  const inbox = new SharedMongoDomainEventInboxService(connection);
  const event = createDomainEventEnvelope({
    module: 'SharedInfrastructure',
    eventName: 'Fault.InboxCommitBeforeAck',
    schemaVersion: 1,
    tenantId: 'fault-tenant-' + suffix,
    payload: { effectKey },
  });
  let child;

  try {
    await inbox.onModuleInit();
    await activateSharedInboxConsumer(inbox, consumerName);
    await redis.xadd(streamKey, '*', 'eventId', event.eventId, 'envelope', JSON.stringify(event));

    // The child runs the real Consumer + Mongo transactional Inbox in a
    // separate OS process. It exits synchronously only after consume() has
    // committed the receipt/effect and immediately before Redis XACK.
    const childSource = `
      import mongoose from 'mongoose';
      import Redis from 'ioredis';
      import { z } from 'zod';
      import {
        DomainEventSchemaRegistry,
        RedisStreamDomainEventConsumer,
        SharedMongoDomainEventInboxService,
      } from './src/Shared/EventAudit/index.ts';

      const connection = await mongoose.createConnection(process.env.SELLER_APPLICATION_TEST_MONGO_URI, {
        serverSelectionTimeoutMS: 5000, maxPoolSize: 10,
      }).asPromise();
      const redis = new Redis(process.env.REDIS_URL, {
        enableOfflineQueue: false, autoResendUnfulfilledCommands: false,
        maxRetriesPerRequest: 1, connectTimeout: 5000,
      });
      redis.on('error', () => undefined);
      if (redis.status !== 'ready') await new Promise(resolve => redis.once('ready', resolve));
      const registry = new DomainEventSchemaRegistry();
      registry.register('Fault.InboxCommitBeforeAck', 1,
        z.object({ effectKey: z.string().min(1) }).strict(),
        { retentionPolicy: { policyId: 'fault-injection-permanent', policyVersion: 1, mode: 'PERMANENT', retentionScore: '100' } });
      const inbox = new SharedMongoDomainEventInboxService(connection);
      await inbox.onModuleInit();
      const consumerName = ${JSON.stringify(consumerName)};
      const consumer = new RedisStreamDomainEventConsumer({
        call: async (...args) => {
          if (args[0] === 'XACK') process.exit(86);
          return redis.call(...args);
        },
      }, inbox, registry, {
        async apply(received, session) {
          await connection.collection('shared_domain_event_consumer_fault_effects').insertOne({
            _id: received.payload.effectKey, eventId: received.eventId,
          }, { session });
        },
      }, {
        consumerName,
        policy: ${JSON.stringify(policy(consumerName))},
        supportedEventNames: ['Fault.InboxCommitBeforeAck'],
        streamKey: ${JSON.stringify(streamKey)},
        quarantineStreamKey: ${JSON.stringify(quarantineKey)},
        consumerId: 'fault-child-' + process.pid,
        batchSize: 1, concurrency: 1, blockMs: 5, claimIdleMs: 1000, maxDeliveryAttempts: 3,
      });
      await consumer.pollOnce();
      process.exit(87);
    `;

    child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource], {
      cwd: process.cwd(), env: process.env, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exit = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('consumer crash-window child timed out: ' + stderr));
      }, 15_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    assert.equal(exit.code, 86, 'child must die after Inbox commit and before XACK: ' + stderr);

    assert.equal(await effects.countDocuments({ _id: effectKey }), 1,
      'MongoDB-local effect must be durable before the deliberate process death');
    assert.equal(await receipts.countDocuments({
      consumerName, eventId: event.eventId, status: 'PROCESSED',
    }), 1, 'Inbox receipt must commit with the local effect');

    await new Promise(resolve => setTimeout(resolve, 1100));
    const recoveryConsumer = new RedisStreamDomainEventConsumer(redis, inbox, eventSchema(), {
      async apply(received, session) {
        await effects.insertOne({ _id: received.payload.effectKey, eventId: received.eventId }, { session });
      },
    }, {
      consumerName, policy: policy(consumerName),
      supportedEventNames: ['Fault.InboxCommitBeforeAck'],
      streamKey, quarantineStreamKey: quarantineKey,
      consumerId: 'fault-recovery-' + process.pid,
      batchSize: 1, concurrency: 1, blockMs: 5, claimIdleMs: 1000, maxDeliveryAttempts: 3,
    });
    const recovered = await recoveryConsumer.pollOnce();
    assert.equal(recovered.claimed, 1, 'replacement process must reclaim the orphaned PEL entry');
    assert.equal(recovered.duplicates, 1, 'committed receipt must classify recovery as duplicate');
    assert.equal(await effects.countDocuments({ _id: effectKey }), 1,
      'recovery must not repeat the committed local effect');
    assert.equal(Number((await redis.call('XPENDING', streamKey, groupName))[0]), 0,
      'recovered entry must be ACKed after duplicate receipt verification');
  } finally {
    if (child && child.exitCode === null) child.kill('SIGKILL');
    await redis.del(streamKey, quarantineKey).catch(() => undefined);
    await receipts.deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_state').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_audit').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_state').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_audit').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_admission').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_capacity').deleteMany({ consumerName }).catch(() => undefined);
    await effects.deleteMany({ _id: effectKey }).catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
    await connection.close().catch(() => undefined);
  }
});


test('two independent consumer workers competing in one Redis group never apply an event twice', {
  timeout: 30_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  assert.ok(redisUrl, 'REDIS_URL is required; no silent skip');
  const dbName = new URL(mongoUri).pathname.slice(1);
  assert.match(dbName, /(^|_)test($|_)/i, 'refusing non-test database');
  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000, maxPoolSize: 30,
  }).asPromise();
  const redis = await connectRedis();
  const suffix = randomUUID();
  const consumerName = 'race-consumer-' + suffix;
  const streamKey = 'oapi:test:race-stream:' + suffix;
  const quarantineKey = 'oapi:test:race-quarantine:' + suffix;
  const effects = connection.collection('shared_domain_event_consumer_race_effects');
  const receipts = connection.collection('shared_domain_event_inbox');
  // Model two independent worker processes: each owns its own Inbox
  // service/policy registry while sharing the same MongoDB database.
  const firstInbox = new SharedMongoDomainEventInboxService(connection);
  const secondInbox = new SharedMongoDomainEventInboxService(connection);
  const registry = new DomainEventSchemaRegistry();
  registry.register('Fault.ConsumerRace', 1,
    z.object({ effectKey: z.string().min(1) }).strict(),
    { retentionPolicy: {
      policyId: 'consumer-race-permanent', policyVersion: 1,
      mode: 'PERMANENT', retentionScore: '100',
    } });
  const events = Array.from({ length: 20 }, (_, index) => createDomainEventEnvelope({
    module: 'SharedInfrastructure',
    eventName: 'Fault.ConsumerRace',
    schemaVersion: 1,
    tenantId: 'race-tenant-' + suffix,
    payload: { effectKey: 'race-effect:' + suffix + ':' + index },
  }));
  const handler = {
    async apply(received, session) {
      await effects.insertOne({
        _id: received.payload.effectKey, eventId: received.eventId,
      }, { session });
    },
  };
  const makeConsumer = (consumerId, workerInbox) => new RedisStreamDomainEventConsumer(
    redis, workerInbox, registry, handler, {
      consumerName, policy: policy(consumerName),
      supportedEventNames: ['Fault.ConsumerRace'],
      streamKey, quarantineStreamKey: quarantineKey,
      consumerId, batchSize: 10, concurrency: 4, blockMs: 5,
      claimIdleMs: 1000, maxDeliveryAttempts: 3,
    },
  );

  try {
    await Promise.all([firstInbox.onModuleInit(), secondInbox.onModuleInit()]);
    await activateSharedInboxConsumer(firstInbox, consumerName);
    for (const event of events) {
      await redis.xadd(streamKey, '*', 'eventId', event.eventId, 'envelope', JSON.stringify(event));
    }
    const firstWorker = makeConsumer('race-worker-one', firstInbox);
    const secondWorker = makeConsumer('race-worker-two', secondInbox);

    // Provision the shared group before starting independent workers. Group
    // creation is a one-time infrastructure operation; this fault test targets
    // concurrent PEL reads, claims and transactional processing, not a race
    // between two XGROUP CREATE commands during bootstrap.
    await firstWorker.ensureGroup();

    const [first, second] = await Promise.all([
      firstWorker.pollOnce(),
      secondWorker.pollOnce(),
    ]);
    assert.equal(first.processed + second.processed, events.length,
      'the competing consumers must collectively process the complete batch');
    assert.equal(await effects.countDocuments({}), events.length,
      'each event must produce exactly one committed local effect');
    assert.equal(await receipts.countDocuments({
      consumerName, status: 'PROCESSED',
    }), events.length, 'each logical event must have one processed receipt');
    assert.equal(Number((await redis.call('XPENDING', streamKey, consumerName))[0]), 0,
      'no successfully processed entry may remain pending');
  } finally {
    await redis.del(streamKey, quarantineKey).catch(() => undefined);
    await receipts.deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_admission').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_capacity').deleteMany({ consumerName }).catch(() => undefined);
    await effects.deleteMany({ _id: { $regex: suffix } }).catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
    await connection.close().catch(() => undefined);
  }
});


test('MongoDB Inbox outage and quarantine storage outage preserve pending entries for recovery', {
  timeout: 35_000,
}, async () => {
  assert.ok(mongoUri, 'SELLER_APPLICATION_TEST_MONGO_URI is required; no silent skip');
  assert.ok(redisUrl, 'REDIS_URL is required; no silent skip');
  const dbName = new URL(mongoUri).pathname.slice(1);
  assert.match(dbName, /(^|_)test($|_)/i, 'refusing non-test database');
  const connection = await mongoose.createConnection(mongoUri, {
    serverSelectionTimeoutMS: 5000, maxPoolSize: 20,
  }).asPromise();
  const redis = await connectRedis();
  const suffix = randomUUID();
  const consumerName = 'outage-consumer-' + suffix;
  const streamKey = 'oapi:test:outage-stream:' + suffix;
  const quarantineKey = 'oapi:test:outage-quarantine:' + suffix;
  const effects = connection.collection('shared_domain_event_consumer_outage_effects');
  const inbox = new SharedMongoDomainEventInboxService(connection);
  const registry = new DomainEventSchemaRegistry();
  registry.register('Fault.MongoOutage', 1,
    z.object({ effectKey: z.string().min(1) }).strict(),
    { retentionPolicy: {
      policyId: 'fault-outage-permanent', policyVersion: 1,
      mode: 'PERMANENT', retentionScore: '100',
    } });
  let mongoUnavailable = true;
  let quarantineUnavailable = true;
  const originalConsume = inbox.consume.bind(inbox);
  inbox.consume = async (...args) => {
    if (mongoUnavailable) {
      throw Object.assign(new Error('injected MongoDB Inbox persistence outage'), {
        code: 'MONGO_UNAVAILABLE',
      });
    }
    return originalConsume(...args);
  };
  const consumerRedis = {
    async call(...args) {
      if (quarantineUnavailable && args[0] === 'EVAL') {
        throw Object.assign(new Error('injected quarantine storage outage'), {
          code: 'REDIS_QUARANTINE_UNAVAILABLE',
        });
      }
      return redis.call(...args);
    },
  };
  const consumer = new RedisStreamDomainEventConsumer(consumerRedis, inbox, registry, {
    async apply(event, session) {
      await effects.insertOne({
        _id: event.payload.effectKey,
        eventId: event.eventId,
      }, { session });
    },
  }, {
    consumerName,
    policy: policy(consumerName),
    supportedEventNames: ['Fault.MongoOutage'],
    streamKey,
    quarantineStreamKey: quarantineKey,
    consumerId: 'outage-worker-' + process.pid,
    batchSize: 1,
    concurrency: 1,
    blockMs: 5,
    claimIdleMs: 1000,
    maxDeliveryAttempts: 3,
  });

  try {
    await inbox.onModuleInit();
    await activateSharedInboxConsumer(inbox, consumerName);
    await consumer.ensureGroup();

    const event = createDomainEventEnvelope({
      module: 'SharedInfrastructure',
      eventName: 'Fault.MongoOutage',
      schemaVersion: 1,
      tenantId: 'outage-tenant-' + suffix,
      payload: { effectKey: 'outage-effect:' + suffix },
    });
    await redis.xadd(streamKey, '*', 'eventId', event.eventId, 'envelope', JSON.stringify(event));

    const mongoFailure = await consumer.pollOnce();
    assert.equal(mongoFailure.retrying, 1,
      'MongoDB transaction failure must leave the Redis entry pending rather than acknowledging it');
    assert.equal(Number((await redis.call('XPENDING', streamKey, consumerName))[0]), 1);
    assert.equal(await effects.countDocuments({ _id: event.payload.effectKey }), 0);
    assert.equal(await connection.collection('shared_domain_event_inbox')
      .countDocuments({ consumerName, eventId: event.eventId }), 0);

    mongoUnavailable = false;
    await new Promise(resolve => setTimeout(resolve, 1100));
    const mongoRecovered = await consumer.pollOnce();
    assert.equal(mongoRecovered.claimed, 1);
    assert.equal(mongoRecovered.processed, 1);
    assert.equal(await effects.countDocuments({ _id: event.payload.effectKey }), 1);

    const poisonEntryId = await redis.xadd(streamKey, '*',
      'eventId', 'malformed-' + suffix, 'envelope', '{invalid-json');
    await assert.rejects(() => consumer.pollOnce(), /quarantine storage outage/);
    assert.equal(Number((await redis.call('XPENDING', streamKey, consumerName))[0]), 1,
      'failed quarantine persistence must not ACK or discard the poison entry');
    assert.equal((await redis.xrange(quarantineKey, '-', '+')).length, 0);

    quarantineUnavailable = false;
    await new Promise(resolve => setTimeout(resolve, 1100));
    const quarantineRecovered = await consumer.pollOnce();
    assert.equal(quarantineRecovered.claimed, 1);
    assert.equal(quarantineRecovered.quarantined, 1);
    const quarantineEntries = await redis.xrange(quarantineKey, '-', '+');
    assert.equal(quarantineEntries.length, 1);
    const quarantineFields = Object.fromEntries(Array.from(
      { length: quarantineEntries[0][1].length / 2 },
      (_, index) => [
        quarantineEntries[0][1][index * 2],
        quarantineEntries[0][1][index * 2 + 1],
      ],
    ));
    assert.equal(quarantineFields.sourceEntryId, poisonEntryId);
    assert.equal(quarantineFields.errorCode, 'INVALID_OR_UNREGISTERED_EVENT');
    assert.equal(Number((await redis.call('XPENDING', streamKey, consumerName))[0]), 0,
      'source entry is acknowledged only after quarantine persistence succeeds');
  } finally {
    await redis.del(streamKey, quarantineKey).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_state').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_event_inbox_cutover_audit').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_admission').deleteMany({ consumerName }).catch(() => undefined);
    await connection.collection('shared_domain_event_inbox_capacity').deleteMany({ consumerName }).catch(() => undefined);
    await effects.deleteMany({ _id: { $regex: suffix } }).catch(() => undefined);
    await redis.quit().catch(() => redis.disconnect());
    await connection.close().catch(() => undefined);
  }
});
