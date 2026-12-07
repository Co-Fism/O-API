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
