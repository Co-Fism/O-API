import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AggregateRoot, DomainEvent } from '../src/Shared/Domain/DomainCore.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserRegistry.schema.ts';
import { MongoPCCUserProvisioningRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserProvisioning.repository.ts';

const uri = process.env.PCC_USERS_MONGO_URI;

class IntegrationEvent extends DomainEvent {
  eventName = 'integration.aggregate-created';
  eventVersion = 1;
  constructor(id, version) { super(id, version, { actorId: 'integration-owner' }); }
}
class IntegrationAggregate extends AggregateRoot {
  constructor() { super(); }
  create(id) { this.recordEvent(v => new IntegrationEvent(id, v)); }
}

test('Mongo replica-set transaction commits state and outbox together and rolls both back on duplicate event', {
  skip: !uri,
}, async () => {
  const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    await connection.dropDatabase();
    const stateSchema = new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' });
    const State = connection.model('PCCUsersOutboxIntegrationState', stateSchema);
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Registry = connection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
    await Promise.all([State.init(), Events.init(), Registry.init()]);
    const committer = new MongoPCCUsersAggregateCommitter(Events);

    const first = new IntegrationAggregate();
    first.create('stream-1');
    await committer.commit({
      stateModel: State, aggregate: first, aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-1',
      snapshot: { aggregateId: 'stream-1', version: 1, value: 'committed' },
      filter: { aggregateId: 'stream-1', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
    });
    const persistedState = await State.findOne({ aggregateId: 'stream-1' }).lean();
    const persistedEvents = await Events.find({ aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-1' }).lean();
    assert.equal(persistedState.value, 'committed');
    assert.equal(persistedEvents.length, 1);
    assert.equal(first.peekDomainEvents().length, 0);

    const stale = new IntegrationAggregate();
    stale.create('stream-1');
    await assert.rejects(() => committer.commit({
      stateModel: State, aggregate: stale, aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-1',
      snapshot: { aggregateId: 'stream-1', version: 1, value: 'stale-write' },
      filter: { aggregateId: 'stream-1', version: 999 }, expectedVersion: 0,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test optimistic concurrency conflict',
    }), /test optimistic concurrency conflict/);
    assert.equal(stale.peekDomainEvents().length, 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-1' }), 1);


    const second = new IntegrationAggregate();
    second.create('stream-2');
    second.peekDomainEvents()[0].eventId = persistedEvents[0].eventId;
    await assert.rejects(() => committer.commit({
      stateModel: State, aggregate: second, aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-2',
      snapshot: { aggregateId: 'stream-2', version: 1, value: 'must-rollback' },
      filter: { aggregateId: 'stream-2', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
    }));
    assert.equal(await State.countDocuments({ aggregateId: 'stream-2' }), 0);
    assert.equal(second.peekDomainEvents().length, 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'INTEGRATION_TEST', aggregateId: 'stream-1' }), 1);

    const provisioning = new MongoPCCUserProvisioningRepository(Registry, Events);
    const registered = await provisioning.registerUser('new-user-1', 'owner-1');
    assert.equal(registered.userId, 'new-user-1');
    assert.equal(await Registry.countDocuments({ userId: 'new-user-1' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_REGISTRY', aggregateId: 'new-user-1', eventType: 'PCC_USER_REGISTERED' }), 1);

  } finally {
    await connection.close();
  }
});


test('connection boundary rejects state and outbox models from different Mongo connections', {
  skip: !uri,
}, async () => {
  const dbName = `pccusers_connection_mismatch_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri);
  dbUri.pathname = `/${dbName}`;
  const stateConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  const eventConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  try {
    const stateSchema = new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' });
    const State = stateConnection.model('PCCUsersConnectionMismatchState', stateSchema);
    const Events = eventConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    const aggregate = new IntegrationAggregate();
    aggregate.create('mismatch-stream');
    const committer = new MongoPCCUsersAggregateCommitter(Events);

    await assert.rejects(() => committer.commit({
      stateModel: State, aggregate, aggregateType: 'CONNECTION_TEST', aggregateId: 'mismatch-stream',
      snapshot: { aggregateId: 'mismatch-stream', version: 1, value: 'must-not-write' },
      filter: { aggregateId: 'mismatch-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
    }), /same MongoDB connection/);

    assert.equal(await State.countDocuments({ aggregateId: 'mismatch-stream' }), 0);
    assert.equal(await Events.countDocuments({ aggregateType: 'CONNECTION_TEST', aggregateId: 'mismatch-stream' }), 0);
    assert.equal(aggregate.peekDomainEvents().length, 1);
  } finally {
    await stateConnection.dropDatabase();
    await Promise.all([eventConnection.close(), stateConnection.close()]);
  }
});

test('failed connection attempt preserves pending events and a fresh connection can safely retry', {
  skip: !uri,
}, async () => {
  const dbName = `pccusers_connection_retry_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri);
  dbUri.pathname = `/${dbName}`;
  const firstConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 2_000 }).asPromise();
  const stateSchema = new mongoose.Schema({
    aggregateId: { type: String, required: true, unique: true },
    version: { type: Number, required: true },
    value: { type: String, required: true },
  }, { versionKey: false, strict: 'throw' });
  const FirstState = firstConnection.model('PCCUsersConnectionRetryState', stateSchema);
  const FirstEvents = firstConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
  await Promise.all([FirstState.init(), FirstEvents.init()]);
  const aggregate = new IntegrationAggregate();
  aggregate.create('retry-stream');
  await firstConnection.close();

  try {
    const firstCommitter = new MongoPCCUsersAggregateCommitter(FirstEvents);
    await assert.rejects(() => firstCommitter.commit({
      stateModel: FirstState, aggregate, aggregateType: 'CONNECTION_RETRY', aggregateId: 'retry-stream',
      snapshot: { aggregateId: 'retry-stream', version: 1, value: 'first-attempt' },
      filter: { aggregateId: 'retry-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
    }));
    assert.equal(aggregate.peekDomainEvents().length, 1);

    const retryConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
    try {
      const RetryState = retryConnection.model('PCCUsersConnectionRetryState', stateSchema);
      const RetryEvents = retryConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
      await Promise.all([RetryState.init(), RetryEvents.init()]);
      const retryCommitter = new MongoPCCUsersAggregateCommitter(RetryEvents);
      await retryCommitter.commit({
        stateModel: RetryState, aggregate, aggregateType: 'CONNECTION_RETRY', aggregateId: 'retry-stream',
        snapshot: { aggregateId: 'retry-stream', version: 1, value: 'recovered' },
        filter: { aggregateId: 'retry-stream', version: 0 }, expectedVersion: 0, upsert: true,
        conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
      });
      assert.equal((await RetryState.findOne({ aggregateId: 'retry-stream' }).lean()).value, 'recovered');
      assert.equal(await RetryEvents.countDocuments({ aggregateType: 'CONNECTION_RETRY', aggregateId: 'retry-stream' }), 1);
      assert.equal(aggregate.peekDomainEvents().length, 0);
    } finally {
      await retryConnection.dropDatabase();
      await retryConnection.close();
    }
  } finally {
    if (firstConnection.readyState !== 0) await firstConnection.close();
  }
});
