import mongoose from 'mongoose';
import Redis from 'ioredis';
import { unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { MongoDomainEventOutboxStore } from '../dist/Shared/EventAudit/Persistence/MongoDomainEventOutboxStore.js';
import { MongoDomainEventDispatcher } from '../dist/Shared/EventAudit/Dispatcher/MongoDomainEventDispatcher.js';
import { RedisStreamDomainEventPublisher } from '../dist/Shared/EventAudit/Dispatcher/RedisStreamDomainEventPublisher.js';
import { MongoReliabilitySignalStore } from '../dist/Shared/EventAudit/Persistence/MongoReliabilitySignalStore.js';
import { MongoReliabilitySignalRecorder } from '../dist/Shared/EventAudit/Persistence/MongoReliabilitySignalRecorder.js';

function integerSetting(name, fallback, minimum, maximum) {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name]);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(name + ' must be an integer between ' + minimum + ' and ' + maximum + '.');
  }
  return value;
}

function wait(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
  });
}

const mongoUri = process.env.MONGO_URI;
if (!mongoUri) throw new Error('MONGO_URI is required by the shared event dispatcher worker.');

const streamKey = process.env.DOMAIN_EVENT_REDIS_STREAM || 'oapi:domain-events:v1';
const pollIntervalMs = integerSetting('DOMAIN_EVENT_DISPATCHER_POLL_MS', 1000, 50, 60_000);
const leaseMs = integerSetting('DOMAIN_EVENT_DISPATCHER_LEASE_MS', 30_000, 2_000, 15 * 60_000);
const publishTimeoutMs = integerSetting('DOMAIN_EVENT_DISPATCHER_PUBLISH_TIMEOUT_MS', 10_000, 1, leaseMs - 1000);
const concurrency = integerSetting('DOMAIN_EVENT_DISPATCHER_CONCURRENCY', 4, 1, 32);
const maxEventsPerBatch = integerSetting('DOMAIN_EVENT_DISPATCHER_BATCH_SIZE', 100, 1, 1000);
const workerId = (process.env.HOSTNAME || hostname()) + ':' + process.pid;
const healthFile = process.env.SHARED_EVENT_DISPATCHER_HEALTH_FILE || '/tmp/shared-event-dispatcher.heartbeat';

// Never let a previous container run's heartbeat make a restarted worker look healthy.
try {
  unlinkSync(healthFile);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const connection = await mongoose.createConnection(mongoUri, {
  serverSelectionTimeoutMS: integerSetting('MONGODB_SERVER_SELECTION_TIMEOUT_MS', 5000, 1000, 60_000),
  maxPoolSize: 20,
}).asPromise();

const redisOptions = {
  enableOfflineQueue: false,
  autoResendUnfulfilledCommands: false,
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  commandTimeout: publishTimeoutMs + 1000,
  retryStrategy: times => Math.min(times * 250, 5000),
};
const redis = process.env.REDIS_URL
  ? new Redis(process.env.REDIS_URL, redisOptions)
  : new Redis({
      host: process.env.REDIS_HOST || 'localhost',
      port: integerSetting('REDIS_PORT', 6379, 1, 65535),
      ...redisOptions,
    });

redis.on('error', error => console.error(JSON.stringify({ level: 'error', event: 'shared_event_dispatcher_redis_client_error', errorName: error instanceof Error ? error.name : 'UnknownError' })));
if (redis.status !== 'ready') await new Promise(resolve => redis.once('ready', resolve));
await redis.ping();
connection.on('error', error => console.error(JSON.stringify({ level: 'error', event: 'shared_event_dispatcher_mongo_client_error', errorName: error instanceof Error ? error.name : 'UnknownError' })));

const outbox = new MongoDomainEventOutboxStore(connection);
const reliabilityStore = new MongoReliabilitySignalStore(connection);
const reliabilityRecorder = new MongoReliabilitySignalRecorder(connection, reliabilityStore);
await reliabilityStore.ensureIndexes();
const publisher = new RedisStreamDomainEventPublisher(redis, streamKey);
const dispatcher = new MongoDomainEventDispatcher(outbox, publisher, {
  leaseMs,
  publishTimeoutMs,
  concurrency,
  maxEventsPerBatch,
  reliabilityRecorder,
});

const abortController = new AbortController();
const stop = () => abortController.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

const metrics = { batches: 0, published: 0, retryScheduled: 0, failed: 0, leaseLost: 0, dependencyErrors: 0 };
let consecutiveDependencyErrors = 0;
let lastMetricsAt = Date.now();

console.log(JSON.stringify({
  level: 'info',
  event: 'shared_event_dispatcher_started',
  workerId,
  streamKey,
  pollIntervalMs,
  leaseMs,
  publishTimeoutMs,
  concurrency,
  maxEventsPerBatch,
}));

try {
  while (!abortController.signal.aborted) {
    try {
      const outcomes = await dispatcher.runBatch(undefined, abortController.signal);
      await connection.db.admin().command({ ping: 1 });
      await redis.ping();
      consecutiveDependencyErrors = 0;
      metrics.batches++;
      for (const outcome of outcomes) {
        if (outcome.status === 'PUBLISHED') metrics.published++;
        else if (outcome.status === 'RETRY_SCHEDULED') metrics.retryScheduled++;
        else if (outcome.status === 'FAILED') metrics.failed++;
        else if (outcome.status === 'LEASE_LOST') metrics.leaseLost++;
      }

      // The heartbeat advances only after both persistence and broker health
      // checks succeed. A live but dependency-isolated process is unhealthy.
      writeFileSync(healthFile, String(Date.now()) + '\n', { mode: 0o600 });

      const now = Date.now();
      if (now - lastMetricsAt >= 60_000) {
        console.log(JSON.stringify({
          level: 'info',
          event: 'shared_event_dispatcher_metrics',
          workerId,
          ...metrics,
          consecutiveDependencyErrors,
        }));
        for (const key of Object.keys(metrics)) metrics[key] = 0;
        lastMetricsAt = now;
      }

      if (outcomes.length === 0) await wait(pollIntervalMs, abortController.signal);
    } catch (error) {
      consecutiveDependencyErrors++;
      metrics.dependencyErrors++;
      console.error(JSON.stringify({
        level: 'error',
        event: 'shared_event_dispatcher_dependency_failure',
        workerId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        errorCode: typeof error?.code === 'string' ? error.code.slice(0, 100) : 'DEPENDENCY_FAILURE',
        consecutiveDependencyErrors,
      }));
      const backoff = Math.min(30_000, 500 * (2 ** Math.min(consecutiveDependencyErrors, 6)));
      await wait(backoff + Math.floor(Math.random() * Math.max(1, backoff / 4)), abortController.signal);
    }
  }
} finally {
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  try { await redis.quit(); } catch { redis.disconnect(); }
  await connection.close().catch(() => undefined);
  console.log(JSON.stringify({ level: 'info', event: 'shared_event_dispatcher_stopped', workerId }));
}
