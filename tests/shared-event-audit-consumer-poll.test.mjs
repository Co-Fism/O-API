import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createDomainEventEnvelope, DomainEventSchemaRegistry, RedisStreamDomainEventConsumer } from '../src/Shared/EventAudit/index.ts';

const policy = { policyId: 'poll-drain-test', policyVersion: 1, retention: { mode: 'PERMANENT' }, requireTenantId: false, maxEnvelopeBytes: 64 * 1024, admissionWindowSeconds: 60, maxEventsPerWindow: 100, maxEventsPerTenantWindow: 20, maxStoredReceipts: 100, maxStoredReceiptsPerTenant: 20 };

test('consumer poll drains sibling entries before releasing its poll guard after a Redis failure', async () => {
  const event = createDomainEventEnvelope({ module: 'PollDrainTest', eventName: 'PollDrain.Valid', schemaVersion: 1, payload: { effectKey: 'blocked-effect' } });
  const streamKey = 'oapi:test:poll-drain';
  let releaseHandler;
  let handlerStarted = false;
  let pollSettled = false;
  const blocked = new Promise(resolve => { releaseHandler = resolve; });
  const redis = {
    async call(command, ...args) {
      if (command === 'XGROUP') throw new Error('BUSYGROUP already exists');
      if (command === 'XAUTOCLAIM') return ['0-0', []];
      if (command === 'XREADGROUP') return [streamKey, [
        ['1-0', ['eventId', 'not-a-uuid', 'envelope', '{invalid-json']],
        ['2-0', ['eventId', event.eventId, 'envelope', JSON.stringify(event)]],
      ]];
      if (command === 'XPENDING') return [[args[2], 'consumer', 0, 1]];
      if (command === 'EVAL') throw new Error('INJECTED_QUARANTINE_WRITE_FAILURE');
      if (command === 'XACK') return 1;
      throw new Error('UNEXPECTED_REDIS_COMMAND_' + command);
    },
  };
  const inbox = { registerConsumerPolicy() {}, async consume(_name, _event, apply) { await apply({}); return 'PROCESSED'; } };
  const schemas = new DomainEventSchemaRegistry();
  schemas.register('PollDrain.Valid', 1, z.object({ effectKey: z.string() }).strict(), { retentionPolicy: { policyId: 'poll-drain-retention', policyVersion: 1, mode: 'PERMANENT', retentionScore: '100' } });
  const consumer = new RedisStreamDomainEventConsumer(redis, inbox, schemas, {
    async apply() { handlerStarted = true; await blocked; },
  }, { consumerName: 'poll-drain-consumer', policy, supportedEventNames: ['PollDrain.Valid'], streamKey, quarantineStreamKey: 'oapi:test:poll-drain-quarantine', batchSize: 2, concurrency: 2, blockMs: 1, claimIdleMs: 1000, maxDeliveryAttempts: 2 });
  const poll = consumer.pollOnce().finally(() => { pollSettled = true; });
  for (let attempt = 0; attempt < 20 && !handlerStarted; attempt++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(handlerStarted, true, 'the sibling handler must be in flight');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pollSettled, false, 'pollOnce must not release its single-poll guard while a sibling entry is still executing');
  releaseHandler();
  await assert.rejects(poll, /INJECTED_QUARANTINE_WRITE_FAILURE/);
  assert.equal(pollSettled, true);
});
