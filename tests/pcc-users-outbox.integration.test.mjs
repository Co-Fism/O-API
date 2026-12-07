import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { AggregateRoot, DomainEvent } from '../src/Shared/Domain/DomainCore.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserRegistry.schema.ts';
import { MongoPCCUserProvisioningRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserProvisioning.repository.ts';
import { PCCUsersMongoMapper } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Mappers/PCCUsersMongoMapper.ts';


import { PCCUserAccessProfileSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserAccessProfile.schema.ts';
import { PCCPermissionCatalogSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCPermissionCatalog.schema.ts';
import { PCCUserGroupSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserGroup.schema.ts';
import { PCCRoleDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCRoleDefinition.schema.ts';
import { PCCLevelDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCLevelDefinition.schema.ts';
import { PCCDelegationSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCDelegation.schema.ts';
import { PCCAccessPolicySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessPolicy.schema.ts';
import { PCCAccessChangeRequestSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessChangeRequest.schema.ts';
import { PCCUsersModule } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/PCCUsers.module.ts';

const uri = process.env.PCC_USERS_MONGO_URI;

class IntegrationEvent extends DomainEvent {
  eventName = 'integration.aggregate-created';
  eventVersion = 1;
  constructor(id, version) { super(id, version, { actorId: 'integration-owner' }); }
}
class IntegrationAggregate extends AggregateRoot {
  constructor(version = 0) { super(version); }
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


test('PCCUsers Mongo mapper clones snapshots and strips persistence-only metadata', () => {
  const timestamp = new Date('2026-12-07T10:00:00.000Z');
  const snapshot = { id: 'mapper-1', version: 3, nested: { dates: [timestamp] } };
  const persisted = PCCUsersMongoMapper.toPersistence(snapshot);
  assert.notStrictEqual(persisted, snapshot);
  assert.notStrictEqual(persisted.nested, snapshot.nested);
  assert.notStrictEqual(persisted.nested.dates[0], timestamp);
  const restored = PCCUsersMongoMapper.fromPersistence({
    ...persisted, _id: 'mongo-id', __v: 7,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-07T10:00:00.000Z'),
  });
  assert.deepEqual(restored, persisted);
  assert.throws(() => PCCUsersMongoMapper.toPersistence({ invalid: new Date('invalid') }), /Invalid Date/);
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => PCCUsersMongoMapper.toPersistence(cyclic), /Cyclic values/);
});

test('simultaneous first commits for the same aggregate produce one state and one outbox event', {
  skip: !uri,
}, async () => {
  const dbName = `pccusers_concurrency_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri);
  dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const stateSchema = new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' });
    const State = connection.model('PCCUsersConcurrentState', stateSchema);
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    const committer = new MongoPCCUsersAggregateCommitter(Events);
    const aggregates = [new IntegrationAggregate(), new IntegrationAggregate()];
    aggregates.forEach(aggregate => aggregate.create('racing-stream'));
    const attempts = await Promise.allSettled(aggregates.map((aggregate, index) => committer.commit({
      stateModel: State, aggregate, aggregateType: 'CONCURRENCY_TEST', aggregateId: 'racing-stream',
      snapshot: { aggregateId: 'racing-stream', version: 1, value: `writer-${index}` },
      filter: { aggregateId: 'racing-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'concurrent first-write conflict',
    })));
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(attempts.filter(result => result.status === 'rejected').length, 1);
    assert.equal(await State.countDocuments({ aggregateId: 'racing-stream' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'CONCURRENCY_TEST', aggregateId: 'racing-stream' }), 1);
    assert.equal(aggregates.filter(aggregate => aggregate.peekDomainEvents().length === 0).length, 1);
    assert.equal(aggregates.filter(aggregate => aggregate.peekDomainEvents().length === 1).length, 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});

test('PCC user provisioning rejects registry and event models from different Mongo connections', {
  skip: !uri,
}, async () => {
  const dbName = `pccusers_provisioning_boundary_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri);
  dbUri.pathname = `/${dbName}`;
  const registryConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  const eventConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  try {
    const Registry = registryConnection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
    const Events = eventConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([Registry.init(), Events.init()]);
    const repository = new MongoPCCUserProvisioningRepository(Registry, Events);
    await assert.rejects(() => repository.registerUser('boundary-user', 'owner-1'), /same MongoDB connection/);
    assert.equal(await Registry.countDocuments({ userId: 'boundary-user' }), 0);
    assert.equal(await Events.countDocuments({ aggregateId: 'boundary-user' }), 0);
  } finally {
    await registryConnection.dropDatabase();
    await Promise.all([eventConnection.close(), registryConnection.close()]);
  }
});


test('PCCUsers persistence schemas enforce strict versioned records and required identity indexes', () => {
  const contracts = [
    [PCCUserAccessProfileSchemaFactory, 'userId', 'uq_pcc_user_access_profile_user'],
    [PCCPermissionCatalogSchemaFactory, 'code', 'uq_pcc_permission_code'],
    [PCCUserGroupSchemaFactory, 'groupId', 'uq_pcc_user_group_id'],
    [PCCRoleDefinitionSchemaFactory, 'id', 'uq_pcc_role_definition_id'],
    [PCCLevelDefinitionSchemaFactory, 'id', 'uq_pcc_level_definition_id'],
    [PCCDelegationSchemaFactory, 'id', 'uq_pcc_delegation_id'],
    [PCCAccessPolicySchemaFactory, 'id', 'uq_pcc_access_policy_id'],
    [PCCAccessChangeRequestSchemaFactory, 'id', 'uq_pcc_access_change_request_id'],
  ];
  for (const [schema, identity, indexName] of contracts) {
    assert.equal(schema.options.strict, 'throw');
    assert.equal(schema.options.versionKey, false);
    assert.ok(schema.path(identity), `missing identity path: ${identity}`);
    const indexes = schema.indexes();
    assert.ok(indexes.some(([keys, options]) =>
      keys[identity] === 1 && options.unique === true && options.name === indexName
    ), `missing unique identity index: ${indexName}`);
    assert.ok(schema.path('version'), `missing aggregate version path for ${identity}`);
  }
  const eventIndexes = PCCUserEventSchemaFactory.indexes();
  assert.ok(eventIndexes.some(([keys, options]) => keys.eventId === 1 && options.unique === true));
  assert.ok(eventIndexes.some(([keys, options]) =>
    keys.aggregateType === 1 && keys.aggregateId === 1 && keys.aggregateVersion === 1 && options.unique === true
  ));
});

test('PCCUsers module registers all eight aggregate repository adapters behind their ports', () => {
  const providers = Reflect.getMetadata('providers', PCCUsersModule) ?? [];
  const expectedTokens = [
    'PCC_USER_ACCESS_PROFILE_REPOSITORY',
    'PCC_PERMISSION_CATALOG_REPOSITORY',
    'PCC_USER_GROUP_REPOSITORY',
    'PCC_ROLE_DEFINITION_REPOSITORY',
    'PCC_LEVEL_DEFINITION_REPOSITORY',
    'PCC_DELEGATION_GRANT_REPOSITORY',
    'PCC_ACCESS_POLICY_REPOSITORY',
    'PCC_ACCESS_CHANGE_REQUEST_REPOSITORY',
  ];
  const tokens = new Set(providers.map(provider =>
    typeof provider === 'object' && provider !== null ? provider.provide : provider
  ));
  for (const tokenName of expectedTokens) {
    // Tokens are symbols; compare their descriptions to keep this contract readable.
    assert.ok([...tokens].some(token => typeof token === 'symbol' && token.description === tokenName),
      `missing provider token ${tokenName}`);
  }
});

test('concurrent updates from the same expected version persist exactly one winner', { skip: !uri }, async () => {
  const dbName = `pccusers_update_race_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const stateSchema = new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' });
    const State = connection.model('PCCUsersConcurrentUpdateState', stateSchema);
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    const committer = new MongoPCCUsersAggregateCommitter(Events);
    const initial = new IntegrationAggregate();
    initial.create('update-race');
    await committer.commit({
      stateModel: State, aggregate: initial, aggregateType: 'UPDATE_RACE', aggregateId: 'update-race',
      snapshot: { aggregateId: 'update-race', version: 1, value: 'initial' },
      filter: { aggregateId: 'update-race', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'initial conflict',
    });
    const writers = [new IntegrationAggregate(1), new IntegrationAggregate(1)];
    writers.forEach(writer => writer.create('update-race'));
    const results = await Promise.allSettled(writers.map((aggregate, index) => committer.commit({
      stateModel: State, aggregate, aggregateType: 'UPDATE_RACE', aggregateId: 'update-race',
      snapshot: { aggregateId: 'update-race', version: 2, value: `writer-${index}` },
      filter: { aggregateId: 'update-race', version: 1 }, expectedVersion: 1, upsert: false,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'concurrent update conflict',
    })));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    assert.equal((await State.findOne({ aggregateId: 'update-race' }).lean()).version, 2);
    assert.equal(await Events.countDocuments({ aggregateType: 'UPDATE_RACE', aggregateId: 'update-race' }), 2);
    assert.equal(writers.filter(writer => writer.peekDomainEvents().length === 0).length, 1);
    assert.equal(writers.filter(writer => writer.peekDomainEvents().length === 1).length, 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});

test('transient outbox write failure is retried atomically by withTransaction', { skip: !uri }, async () => {
  const dbName = `pccusers_transient_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const State = connection.model('PCCUsersTransientState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true }, version: Number, value: String,
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    await connection.db.admin().command({
      configureFailPoint: 'failCommand', mode: { times: 1 },
      data: { failCommands: ['insert'], errorCode: 112, errorLabels: ['TransientTransactionError'] },
    });
    const aggregate = new IntegrationAggregate(); aggregate.create('transient-stream');
    await new MongoPCCUsersAggregateCommitter(Events).commit({
      stateModel: State, aggregate, aggregateType: 'TRANSIENT_TEST', aggregateId: 'transient-stream',
      snapshot: { aggregateId: 'transient-stream', version: 1, value: 'committed-after-retry' },
      filter: { aggregateId: 'transient-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'transient conflict',
    });
    assert.equal(await State.countDocuments({ aggregateId: 'transient-stream' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'TRANSIENT_TEST', aggregateId: 'transient-stream' }), 1);
    assert.equal(aggregate.peekDomainEvents().length, 0);
  } finally {
    await connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' }).catch(() => undefined);
    await connection.dropDatabase();
    await connection.close();
  }
});

test('non-retryable outbox failure rolls back aggregate state and retains pending event', { skip: !uri }, async () => {
  const dbName = `pccusers_abort_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const State = connection.model('PCCUsersAbortState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true }, version: Number, value: String,
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    await connection.db.admin().command({
      configureFailPoint: 'failCommand', mode: { times: 1 },
      data: { failCommands: ['insert'], errorCode: 2 },
    });
    const aggregate = new IntegrationAggregate(); aggregate.create('abort-stream');
    await assert.rejects(() => new MongoPCCUsersAggregateCommitter(Events).commit({
      stateModel: State, aggregate, aggregateType: 'ABORT_TEST', aggregateId: 'abort-stream',
      snapshot: { aggregateId: 'abort-stream', version: 1, value: 'must-rollback' },
      filter: { aggregateId: 'abort-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'abort conflict',
    }));
    assert.equal(await State.countDocuments({ aggregateId: 'abort-stream' }), 0);
    assert.equal(await Events.countDocuments({ aggregateType: 'ABORT_TEST', aggregateId: 'abort-stream' }), 0);
    assert.equal(aggregate.peekDomainEvents().length, 1);
  } finally {
    await connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' }).catch(() => undefined);
    await connection.dropDatabase();
    await connection.close();
  }
});


test('unknown commit acknowledgement is retried without duplicating state or outbox events', { skip: !uri }, async () => {
  const dbName = `pccusers_unknown_commit_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const State = connection.model('PCCUsersUnknownCommitState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true }, version: Number, value: String,
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    await connection.db.admin().command({
      configureFailPoint: 'failCommand', mode: { times: 1 },
      data: { failCommands: ['commitTransaction'], errorCode: 91, errorLabels: ['UnknownTransactionCommitResult'] },
    });
    const aggregate = new IntegrationAggregate(); aggregate.create('unknown-commit-stream');
    await new MongoPCCUsersAggregateCommitter(Events).commit({
      stateModel: State, aggregate, aggregateType: 'UNKNOWN_COMMIT_TEST', aggregateId: 'unknown-commit-stream',
      snapshot: { aggregateId: 'unknown-commit-stream', version: 1, value: 'committed-once' },
      filter: { aggregateId: 'unknown-commit-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'unknown commit conflict',
    });
    assert.equal(await State.countDocuments({ aggregateId: 'unknown-commit-stream' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'UNKNOWN_COMMIT_TEST', aggregateId: 'unknown-commit-stream' }), 1);
    assert.equal(aggregate.peekDomainEvents().length, 0);
  } finally {
    await connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' }).catch(() => undefined);
    await connection.dropDatabase();
    await connection.close();
  }
});
