import test from 'node:test';
import assert from 'node:assert/strict';
import { AggregateRoot, DomainEvent } from '../src/Shared/Domain/DomainCore.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';

class CreatedEvent extends DomainEvent {
  eventName = 'test.aggregate-created';
  eventVersion = 1;
  constructor(id, version) { super(id, version, { actorId: 'owner-1', safe: true }); }
}
class TestAggregate extends AggregateRoot {
  constructor() { super(); }
  create() { this.recordEvent(v => new CreatedEvent('aggregate-1', v)); }
}
function harness({ failInsert = false, matchedCount = 1 } = {}) {
  const calls = [];
  const session = {
    async withTransaction(work, options) { calls.push({ kind: 'transaction-options', options }); calls.push('transaction:start'); await work(); calls.push('transaction:commit'); },
    async endSession() { calls.push('session:end'); },
  };
  const stateModel = {
    db: { async startSession() { calls.push('session:start'); return session; } },
    updateOne(filter, update, options) {
      calls.push({ kind: 'state', filter, update, options });
      return { async exec() { return { matchedCount, upsertedCount: 0 }; } };
    },
  };
  const eventModel = {
    async insertMany(records, options) {
      calls.push({ kind: 'events', records, options });
      if (failInsert) throw new Error('simulated outbox failure');
      return records;
    },
  };
  eventModel.db = stateModel.db;
  return { calls, stateModel, eventModel };
}

test('aggregate state and outbox events commit in the same Mongo session', async () => {
  const aggregate = new TestAggregate();
  aggregate.create();
  const h = harness();
  const committer = new MongoPCCUsersAggregateCommitter(h.eventModel);
  await committer.commit({
    stateModel: h.stateModel, aggregate, aggregateType: 'TEST', aggregateId: 'aggregate-1',
    snapshot: { id: 'aggregate-1', version: 1 }, filter: { id: 'aggregate-1', version: 0 },
    expectedVersion: 0, conflictCode: 'CONFLICT', conflictMessage: 'conflict',
  });
  const state = h.calls.find(x => x.kind === 'state');
  const events = h.calls.find(x => x.kind === 'events');
  assert.ok(state && events);
  assert.equal(state.options.session, events.options.session);
  assert.equal(events.records[0].aggregateType, 'TEST');
  assert.equal(events.records[0].aggregateVersion, 1);
  assert.equal(events.records[0].actorId, 'owner-1');
  assert.equal(aggregate.peekDomainEvents().length, 0);
  assert.ok(h.calls.includes('transaction:commit'));
  const transactionOptions = h.calls.find(x => x.kind === 'transaction-options').options;
  assert.equal(transactionOptions.readPreference, 'primary');
  assert.equal(transactionOptions.readConcern.level, 'snapshot');
  assert.equal(transactionOptions.writeConcern.w, 'majority');
});

test('outbox failure leaves pending domain events available for a safe retry', async () => {
  const aggregate = new TestAggregate();
  aggregate.create();
  const h = harness({ failInsert: true });
  const committer = new MongoPCCUsersAggregateCommitter(h.eventModel);
  await assert.rejects(() => committer.commit({
    stateModel: h.stateModel, aggregate, aggregateType: 'TEST', aggregateId: 'aggregate-1',
    snapshot: { id: 'aggregate-1', version: 1 }, filter: { id: 'aggregate-1', version: 0 },
    expectedVersion: 0, conflictCode: 'CONFLICT', conflictMessage: 'conflict',
  }), /simulated outbox failure/);
  assert.equal(aggregate.peekDomainEvents().length, 1);
  assert.ok(h.calls.includes('session:end'));
  assert.ok(!h.calls.includes('transaction:commit'));
});

test('optimistic concurrency conflict prevents outbox append and event acknowledgement', async () => {
  const aggregate = new TestAggregate();
  aggregate.create();
  const h = harness({ matchedCount: 0 });
  const committer = new MongoPCCUsersAggregateCommitter(h.eventModel);
  await assert.rejects(() => committer.commit({
    stateModel: h.stateModel, aggregate, aggregateType: 'TEST', aggregateId: 'aggregate-1',
    snapshot: { id: 'aggregate-1', version: 1 }, filter: { id: 'aggregate-1', version: 0 },
    expectedVersion: 0, conflictCode: 'CONFLICT', conflictMessage: 'version conflict',
  }), /version conflict/);
  assert.equal(h.calls.some(x => x.kind === 'events'), false);
  assert.equal(aggregate.peekDomainEvents().length, 1);
});

test('commit rejects aggregate version changes without a matching event sequence', async () => {
  const aggregate = new TestAggregate();
  aggregate.create();
  const h = harness();
  const committer = new MongoPCCUsersAggregateCommitter(h.eventModel);
  await assert.rejects(() => committer.commit({
    stateModel: h.stateModel, aggregate, aggregateType: 'TEST', aggregateId: 'aggregate-1',
    snapshot: { id: 'aggregate-1', version: 1 }, filter: { id: 'aggregate-1', version: 0 },
    expectedVersion: 1, conflictCode: 'CONFLICT', conflictMessage: 'conflict',
  }), /event sequence/);
  assert.equal(h.calls.length, 0);
  assert.equal(aggregate.peekDomainEvents().length, 1);
});
