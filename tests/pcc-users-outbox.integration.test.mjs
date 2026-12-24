import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { spawnSync } from 'node:child_process';
import { AggregateRoot, DomainEvent } from '../src/Shared/Domain/DomainCore.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { MongoPCCUserCommandIdempotencyRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserCommandIdempotency.repository.ts';
import { MongoPCCUserStatusHistoryRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserStatusHistory.repository.ts';
import { ChangeUserAccountControlStatusUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/ChangeUserAccountControlStatus.use-case.ts';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserRegistry.schema.ts';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserCommandIdempotency.schema.ts';
import { MongoPCCUserProvisioningRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserProvisioning.repository.ts';
import { PCCUsersMongoMapper } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Mappers/PCCUsersMongoMapper.ts';
import { UserSchema, UserSchemaFactory } from '../src/Modules/User/Infrastructure/Schemas/User.schema.ts';
import { UserRepositoryImpl } from '../src/Modules/User/Infrastructure/Repositories/User.repsitory.impl.ts';
import { UserTemp } from '../src/Modules/User/Domain/Entities/User.entity.ts';
import { UserRole } from '../src/Modules/User/Domain/Enums/Role.enum.ts';
import { UserStatus } from '../src/Modules/User/Domain/Enums/Status.enum.ts';
import { PCCUserProvisioningReconciliationService } from '../src/Modules/User/Application/Services/PCCUserProvisioningReconciliation.service.ts';


import { PCCUserAccessProfileSchema, PCCUserAccessProfileSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserAccessProfile.schema.ts';
import { PCCPermissionCatalogSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCPermissionCatalog.schema.ts';
import { PCCUserGroupSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserGroup.schema.ts';
import { PCCRoleDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCRoleDefinition.schema.ts';
import { PCCLevelDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCLevelDefinition.schema.ts';
import { PCCDelegationSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCDelegation.schema.ts';
import { PCCAccessPolicySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessPolicy.schema.ts';
import { PCCAccessChangeRequestSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessChangeRequest.schema.ts';
import { PCCUsersModule } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/PCCUsers.module.ts';


import {
  RoleDefinition, LevelDefinition, PermissionDefinition, UserAccessProfile, DelegationGrant,
  AccessPolicy, AccessChangeRequest, RoleKind, LevelKind, PermissionRisk, PermissionEffect,
  AccessPolicyStatus, DelegationStatus, AccessChangeRequestStatus, AccountControlStatus,
  AccessScope, AssignmentPeriod, AuthorityCeiling, PermissionGrant, UserId, ActorContext, PermissionCode, LevelId, RoleId, PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { UserGroup } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Entities/UserGroup.entity.ts';
import { MongoAccessChangeRequestRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoAccessChangeRequest.repository.ts';
import { MongoAccessPolicyRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoAccessPolicy.repository.ts';
import { MongoDelegationGrantRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoDelegationGrant.repository.ts';
import { MongoLevelDefinitionRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoLevelDefinition.repository.ts';
import { MongoPermissionCatalogRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPermissionCatalog.repository.ts';
import { MongoRoleDefinitionRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoRoleDefinition.repository.ts';
import { MongoUserAccessProfileRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoUserAccessProfile.repository.ts';
import { MongoUserGroupRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoUserGroup.repository.ts';

const uri = process.env.PCC_USERS_MONGO_URI;
if (!uri) {
  throw new Error('PCC_USERS_MONGO_URI is required; PCCUsers integration tests must never be silently skipped.');
}

class IntegrationEvent extends DomainEvent {
  eventName = 'integration.aggregate-created';
  eventVersion = 1;
  constructor(id, version) { super(id, version, { actorId: 'integration-owner' }); }
}
class IntegrationAggregate extends AggregateRoot {
  constructor(version = 0) { super(version); }
  create(id) { this.recordEvent(v => new IntegrationEvent(id, v)); }
}

test('Mongo replica-set transaction commits state and outbox together and rolls both back on duplicate event', async () => {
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
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    const Profiles = connection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
    await Promise.all([State.init(), Events.init(), Registry.init(), Idempotency.init(), Profiles.init()]);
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

    const provisioning = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
    const registered = await provisioning.registerUser('new-user-1', 'owner-1', AccountControlStatus.DISABLED, 'register-request-0001');
    const replayed = await provisioning.registerUser('new-user-1', 'owner-1', AccountControlStatus.DISABLED, 'register-request-0001');
    assert.equal(registered.userId, 'new-user-1');
    assert.deepEqual(replayed, registered);
    await assert.rejects(
      () => provisioning.registerUser('new-user-1', 'different-owner', AccountControlStatus.DISABLED, 'register-request-0001'),
      error => error?.code === 'PCC_USERS_IDEMPOTENCY_CONFLICT',
    );
    assert.equal(await Registry.countDocuments({ userId: 'new-user-1' }), 1);
    const provisionedProfile = await Profiles.findOne({ userId: 'new-user-1' }).lean();
    assert.equal(provisionedProfile.status, AccountControlStatus.DISABLED);
    assert.equal(provisionedProfile.version, 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_ACCESS_PROFILE', aggregateId: 'new-user-1', eventType: 'pcc.users.user-access-profile.created' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_REGISTRY', aggregateId: 'new-user-1', eventType: 'PCC_USER_REGISTERED' }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: 'PCC_USER_REGISTER', idempotencyKey: 'register-request-0001' }), 1);

    const profileRepository = new MongoUserAccessProfileRepository(Profiles, committer);
    const statusActor = new ActorContext(UserId.create('status-owner'), AuthorityCeiling.create({
      maxRoleRank: 10, maxLevelRank: 10, mayChangeAccountStatus: true,
      permissionGrants:[PermissionGrant.create({permissionCode:'pcc.users.account-status.change',scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'})],
      scopes: [AccessScope.create('PLATFORM', 'users')],
    }), new Date());
    assert.equal(statusActor.authority.hasCapability('mayChangeAccountStatus'),true);
    assert.equal(statusActor.authority.canGrant(
      PermissionCode.create('pcc.users.account-status.change'),
      AccessScope.create('RESOURCE','users','new-user-1'),
      statusActor.authenticatedAt,
    ),true,'PLATFORM users grant must cover the target user resource scope.');
    const changeStatus = new ChangeUserAccountControlStatusUseCase(
      profileRepository,
      new MongoPCCUserCommandIdempotencyRepository(Idempotency),
    );
    const statusCommand = {
      userId: 'new-user-1',
      status: AccountControlStatus.ACTIVE,
      reason: 'Identity verification completed',
      actor: statusActor,
      idempotencyKey: 'pcc-status-change-0001',
      expectedVersion: 1,
    };
    const changed = await changeStatus.execute(statusCommand);
    assert.equal(changed.replayed, false);
    assert.equal(changed.profile.status, AccountControlStatus.ACTIVE);
    const replayedStatus = await changeStatus.execute(statusCommand);
    assert.equal(replayedStatus.replayed, true);
    assert.deepEqual(replayedStatus.profile, changed.profile);
    assert.equal(await Profiles.countDocuments({ userId: 'new-user-1', status: AccountControlStatus.ACTIVE, version: 2 }), 1);

    const statusHistory = new MongoPCCUserStatusHistoryRepository(Events);
    const history = await statusHistory.listByUserId('new-user-1', { limit: 10 });
    assert.equal(history.length, 1);
    assert.equal(history[0].actorId, 'status-owner');
    assert.equal(history[0].previousStatus, AccountControlStatus.DISABLED);
    assert.equal(history[0].currentStatus, AccountControlStatus.ACTIVE);
    assert.equal(history[0].reason, 'Identity verification completed');

  } finally {
    await connection.close();
  }
});


test('connection boundary rejects state and outbox models from different Mongo connections', async () => {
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

test('failed connection attempt preserves pending events and a fresh connection can safely retry', async () => {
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

test('simultaneous first commits for the same aggregate produce one state and one outbox event', async () => {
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

test('PCC user provisioning rejects registry and event models from different Mongo connections', async () => {
  const dbName = `pccusers_provisioning_boundary_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri);
  dbUri.pathname = `/${dbName}`;
  const registryConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  const eventConnection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 5_000 }).asPromise();
  try {
    const Registry = registryConnection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
    const Events = eventConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Idempotency = registryConnection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    const Profiles = registryConnection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
    await Promise.all([Registry.init(), Events.init(), Idempotency.init(), Profiles.init()]);
    const repository = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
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
  const roleGrantsPath=PCCRoleDefinitionSchemaFactory.path('permissionGrants');
  assert.ok(roleGrantsPath?.schema,'Role permissionGrants must use a typed nested schema.');
  assert.equal(roleGrantsPath.schema.options._id,false,'Role permission grant subdocuments must not generate Mongo-only ids.');
  assert.equal(roleGrantsPath.schema.path('scope').schema.options._id,false,'Role permission Scope subdocuments must not generate Mongo-only ids.');
  const mappedLegacySubdocument=PCCUsersMongoMapper.fromPersistence({
    id:'role-mapper-test',
    permissionGrants:[{_id:new mongoose.Types.ObjectId(),permissionCode:'orders.read',scope:{_id:new mongoose.Types.ObjectId(),type:'TENANT',resource:'orders',resourceId:'tenant-1',__v:0}}],
  });
  assert.deepEqual(mappedLegacySubdocument.permissionGrants,[{permissionCode:'orders.read',scope:{type:'TENANT',resource:'orders',resourceId:'tenant-1'}}]);
  const policyRulesPath=PCCAccessPolicySchemaFactory.path('rules');
  assert.ok(policyRulesPath?.schema,'AccessPolicy rules must use a typed nested schema, not Mixed.');
  const policyRuleSchema=policyRulesPath.schema;
  const policyGrantPath=policyRuleSchema.path('permissionGrants');
  assert.ok(policyGrantPath?.schema,'AccessPolicy permissionGrants must use a typed nested schema.');
  assert.ok(policyGrantPath.schema.path('permissionCode'));
  assert.ok(policyGrantPath.schema.path('scope'));
  assert.ok(policyGrantPath.schema.path('scope').schema.path('type'));
  assert.ok(policyGrantPath.schema.path('scope').schema.path('resource'));
  assert.ok(policyGrantPath.schema.path('scope').schema.path('resourceId'));
  const idempotencyIndexes = PCCUserCommandIdempotencySchemaFactory.indexes();
  assert.ok(idempotencyIndexes.some(([keys, options]) => keys.commandName === 1 && keys.idempotencyKey === 1 && options.unique === true));
  assert.ok(idempotencyIndexes.some(([keys, options]) => keys.expiresAt === 1 && options.expireAfterSeconds === 0));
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
    'PCC_USER_PROVISIONING_REPOSITORY',
    'PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY',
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

test('concurrent updates from the same expected version persist exactly one winner', async () => {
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

test('transient outbox write failure is retried atomically by withTransaction', async () => {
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

test('non-retryable outbox failure rolls back aggregate state and retains pending event', async () => {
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


test('unknown commit acknowledgement is retried without duplicating state or outbox events', async () => {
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


test('all eight Mongo repository adapters round-trip aggregates and enforce stale/duplicate writes', async () => {
  const dbName = `pccusers_all_adapters_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    const models = {
      events: connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory),
      profile: connection.model('PCCUserAccessProfileSchema', PCCUserAccessProfileSchemaFactory),
      permission: connection.model('PCCPermissionCatalogSchema', PCCPermissionCatalogSchemaFactory),
      group: connection.model('PCCUserGroupSchema', PCCUserGroupSchemaFactory),
      role: connection.model('PCCRoleDefinitionSchema', PCCRoleDefinitionSchemaFactory),
      level: connection.model('PCCLevelDefinitionSchema', PCCLevelDefinitionSchemaFactory),
      delegation: connection.model('PCCDelegationSchema', (await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCDelegation.schema.ts')).PCCDelegationSchemaFactory),
      policy: connection.model('PCCAccessPolicySchema', (await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessPolicy.schema.ts')).PCCAccessPolicySchemaFactory),
      request: connection.model('PCCAccessChangeRequestSchema', (await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCAccessChangeRequest.schema.ts')).PCCAccessChangeRequestSchemaFactory),
    };
    await Promise.all(Object.values(models).map(model => model.init()));
    const committer = new MongoPCCUsersAggregateCommitter(models.events);
    const ownerCapabilities={
      mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayManagePermissionCatalog:true,
      mayManageDelegations:true,mayManageAccessPolicies:true,mayProvisionUserAccessProfile:true,
      mayManageUserGroups:true,mayCreateCustomRoles:true,mayCreateCustomLevels:true,
      mayChangeAccountStatus:true,mayApproveAccessChanges:true,
    };
    const ownerCapabilityGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
      .filter(([key])=>ownerCapabilities[key]===true)
      .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:AccessScope.create('PLATFORM',required.resource),source:'DIRECT'}));
    const authority = AuthorityCeiling.create({
      maxRoleRank: 100, maxLevelRank: 100, permissionCodes: ['orders.read'],
      permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('PLATFORM','orders'),source:'DIRECT'}),...ownerCapabilityGrants],
      scopes: [AccessScope.create('PLATFORM', '*')],
      ...ownerCapabilities,
    });
    const owner = new ActorContext(UserId.create('owner-1'), authority, new Date());
    const approverGrant=PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayApproveAccessChanges.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'});
    const approver = new ActorContext(UserId.create('approver-1'), AuthorityCeiling.create({
      maxRoleRank: 100, maxLevelRank: 100, scopes: [AccessScope.create('PLATFORM', '*')],
      permissionGrants:[approverGrant],mayApproveAccessChanges: true,
    }), new Date());
    const role = RoleDefinition.create({
      id: 'adapter-role', key: 'adapter.role', name: 'Adapter Role',
      kind: RoleKind.CUSTOM, rank: 10, permissionGrants:[{permissionCode:'orders.read',scope:AccessScope.create('PLATFORM','orders')}], createdBy: 'owner-1',
    }, owner);
    const level = LevelDefinition.create({
      id: 'adapter-level', key: 'adapter.level', name: 'Adapter Level',
      kind: LevelKind.CUSTOM, rank: 10, roleKey: 'adapter.role',
    }, owner);
    const permission = PermissionDefinition.create({
      code: 'orders.read', resource: 'orders', action: 'read',
      risk: PermissionRisk.NORMAL, delegable: true,
    }, owner);
    const profile = UserAccessProfile.create('adapter-user', owner, 'ACTIVE');
    const group = UserGroup.create({ id: 'adapter-group', name: 'Adapter Group', createdBy: 'owner-1' }, owner);
    const period = AssignmentPeriod.create(new Date(Date.now() - 10_000), new Date(Date.now() + 60_000));
    const delegatedCeiling = AuthorityCeiling.create({
      maxRoleRank: 1, maxLevelRank: 1, scopes: [AccessScope.create('PLATFORM', 'orders')],
    });
    const delegation = DelegationGrant.create({
      id: 'adapter-delegation', grantorId: 'owner-1', granteeId: 'delegate-1',
      operations: ['assign'], targetClasses: ['user'], ceiling: delegatedCeiling,
      scopes: [AccessScope.create('PLATFORM', 'orders')], period,
    }, owner);
    const policy = AccessPolicy.create({
      id: 'adapter-policy', name: 'Adapter Policy', priority: 10, createdBy: 'owner-1',
      rules: [{
        permissionCodes: ['orders.read'], permissionGrants:[{permissionCode:'orders.read',scope:AccessScope.create('PLATFORM','orders')}], resource: 'orders', effect: PermissionEffect.ALLOW,
        scopes: [AccessScope.create('PLATFORM', 'orders')],
      }],
    }, owner);
    const request = AccessChangeRequest.create({
      id: 'adapter-request', requesterId: 'owner-1', targetUserId: 'adapter-user',
      changeType: 'ROLE_ASSIGNMENT', payload: { roleId: 'adapter-role' },
      reason: 'Adapter round-trip test', requiredApprovals: 1,
      expiresAt: new Date(Date.now() + 60_000),
    }, owner);

    const repositories = {
      role: new MongoRoleDefinitionRepository(models.role, committer),
      level: new MongoLevelDefinitionRepository(models.level, committer),
      permission: new MongoPermissionCatalogRepository(models.permission, committer),
      profile: new MongoUserAccessProfileRepository(models.profile, committer),
      group: new MongoUserGroupRepository(models.group, committer),
      delegation: new MongoDelegationGrantRepository(models.delegation, committer),
      policy: new MongoAccessPolicyRepository(models.policy, committer),
      request: new MongoAccessChangeRequestRepository(models.request, committer),
    };
    await repositories.role.save(role);
    await repositories.level.save(level);
    await repositories.permission.save(permission);
    await repositories.profile.save(profile);
    await repositories.group.save(group);
    await repositories.delegation.save(delegation);
    await repositories.policy.save(policy);
    await repositories.request.save(request);

    assert.deepEqual((await repositories.role.findById(RoleId.create('adapter-role'))).toSnapshot(), role.toSnapshot());
    assert.deepEqual((await repositories.level.findById(LevelId.create('adapter-level'))).toSnapshot(), level.toSnapshot());
    assert.deepEqual((await repositories.permission.findByCode(PermissionCode.create('orders.read'))).toSnapshot(), permission.toSnapshot());
    assert.deepEqual((await repositories.profile.findByUserId(UserId.create('adapter-user'))).toSnapshot(), profile.toSnapshot());
    assert.deepEqual((await repositories.group.findById('adapter-group')).toSnapshot(), group.toSnapshot());
    assert.deepEqual((await repositories.delegation.findById('adapter-delegation')).toSnapshot(), delegation.toSnapshot());
    assert.deepEqual((await repositories.policy.findById('adapter-policy')).toSnapshot(), policy.toSnapshot());
    assert.equal((await repositories.request.findById('adapter-request')).getStatus(), AccessChangeRequestStatus.PENDING);

    assert.equal(await repositories.role.findById(RoleId.create('missing-role')), null);
    assert.equal(await repositories.level.findById(LevelId.create('missing-level')), null);
    assert.equal(await repositories.permission.findByCode(PermissionCode.create('missing.permission')), null);
    assert.equal(await repositories.profile.findByUserId(UserId.create('missing-user')), null);
    assert.equal(await repositories.group.findById('missing-group'), null);
    assert.equal(await repositories.delegation.findById('missing-delegation'), null);
    assert.equal(await repositories.policy.findById('missing-policy'), null);
    assert.equal(await repositories.request.findById('missing-request'), null);

    const duplicateRole = RoleDefinition.create({
      id: 'adapter-role', key: 'adapter.role.duplicate', name: 'Duplicate',
      kind: RoleKind.CUSTOM, rank: 10, createdBy: 'owner-1',
    }, owner);
    const duplicateLevel = LevelDefinition.create({
      id: 'adapter-level', key: 'adapter.level.duplicate', name: 'Duplicate Level',
      kind: LevelKind.CUSTOM, rank: 11, roleKey: 'adapter.role',
    }, owner);
    const duplicatePermission = PermissionDefinition.create({
      code: 'orders.read', resource: 'orders', action: 'read',
      risk: PermissionRisk.NORMAL, delegable: true,
    }, owner);
    const duplicateProfile = UserAccessProfile.create('adapter-user', owner, 'ACTIVE');
    const duplicateGroup = UserGroup.create({ id: 'adapter-group', name: 'Duplicate Group', createdBy: 'owner-1' }, owner);
    const duplicateDelegation = DelegationGrant.create({
      id: 'adapter-delegation', grantorId: 'owner-1', granteeId: 'delegate-2',
      operations: ['assign'], targetClasses: ['user'], ceiling: delegatedCeiling,
      scopes: [AccessScope.create('PLATFORM', 'orders')], period,
    }, owner);
    const duplicatePolicy = AccessPolicy.create({
      id: 'adapter-policy', name: 'Duplicate Policy', priority: 11, createdBy: 'owner-1',
      rules: [{
        permissionCodes: ['orders.read'], permissionGrants:[{permissionCode:'orders.read',scope:AccessScope.create('PLATFORM','orders')}], resource: 'orders', effect: PermissionEffect.ALLOW,
        scopes: [AccessScope.create('PLATFORM', 'orders')],
      }],
    }, owner);
    const duplicateRequest = AccessChangeRequest.create({
      id: 'adapter-request', requesterId: 'owner-1', targetUserId: 'adapter-user',
      changeType: 'ROLE_ASSIGNMENT', payload: { roleId: 'adapter-role' },
      reason: 'Duplicate adapter request', requiredApprovals: 1,
      expiresAt: new Date(Date.now() + 60_000),
    }, owner);
    const duplicateAttempts = [
      () => repositories.role.save(duplicateRole),
      () => repositories.level.save(duplicateLevel),
      () => repositories.permission.save(duplicatePermission),
      () => repositories.profile.save(duplicateProfile),
      () => repositories.group.save(duplicateGroup),
      () => repositories.delegation.save(duplicateDelegation),
      () => repositories.policy.save(duplicatePolicy),
      () => repositories.request.save(duplicateRequest),
    ];
    await Promise.all(duplicateAttempts.map(attempt => assert.rejects(attempt)));
    for (const duplicate of [duplicateRole, duplicateLevel, duplicatePermission, duplicateProfile, duplicateGroup, duplicateDelegation, duplicatePolicy, duplicateRequest]) {
      assert.equal(duplicate.peekDomainEvents().length, 1);
    }

    const staleRole = await repositories.role.findById(RoleId.create('adapter-role'));
    const winningRole = await repositories.role.findById(RoleId.create('adapter-role'));
    winningRole.rename('Winning Role Rename', owner);
    await repositories.role.save(winningRole, 1);
    staleRole.rename('Stale Role Rename', owner);
    await assert.rejects(() => repositories.role.save(staleRole, 1));
    assert.equal(staleRole.peekDomainEvents().length, 1);
    assert.equal((await repositories.role.findById(RoleId.create('adapter-role'))).getName(), 'Winning Role Rename');

    const staleLevel = await repositories.level.findById(LevelId.create('adapter-level'));
    const winningLevel = await repositories.level.findById(LevelId.create('adapter-level'));
    winningLevel.changeRank(11, owner);
    await repositories.level.save(winningLevel, 1);
    staleLevel.changeRank(12, owner);
    await assert.rejects(() => repositories.level.save(staleLevel, 1));
    assert.equal(staleLevel.peekDomainEvents().length, 1);
    assert.equal((await repositories.level.findById(LevelId.create('adapter-level'))).getRank(), 11);

    const stalePermission = await repositories.permission.findByCode(PermissionCode.create('orders.read'));
    const winningPermission = await repositories.permission.findByCode(PermissionCode.create('orders.read'));
    winningPermission.deactivate(owner);
    await repositories.permission.save(winningPermission, 1);
    stalePermission.deactivate(owner);
    await assert.rejects(() => repositories.permission.save(stalePermission, 1));
    assert.equal(stalePermission.peekDomainEvents().length, 1);
    assert.equal((await repositories.permission.findByCode(PermissionCode.create('orders.read'))).isActive(), false);

    const staleProfile = await repositories.profile.findByUserId(UserId.create('adapter-user'));
    const winningProfile = await repositories.profile.findByUserId(UserId.create('adapter-user'));
    winningProfile.changeStatus(AccountControlStatus.LOCKED, owner, 'winning status update');
    await repositories.profile.save(winningProfile, 1);
    staleProfile.changeStatus(AccountControlStatus.LOCKED, owner, 'stale status update');
    await assert.rejects(() => repositories.profile.save(staleProfile, 1));
    assert.equal(staleProfile.peekDomainEvents().length, 1);
    assert.equal((await repositories.profile.findByUserId(UserId.create('adapter-user'))).getStatus(), AccountControlStatus.LOCKED);

    const staleGroup = await repositories.group.findById('adapter-group');
    const winningGroup = await repositories.group.findById('adapter-group');
    winningGroup.addMember('member-1', owner, period);
    await repositories.group.save(winningGroup, 1);
    staleGroup.addMember('member-1', owner, period);
    await assert.rejects(() => repositories.group.save(staleGroup, 1));
    assert.equal(staleGroup.peekDomainEvents().length, 1);
    assert.equal((await repositories.group.findById('adapter-group')).getMembers().length, 1);

    const staleDelegation = await repositories.delegation.findById('adapter-delegation');
    const winningDelegation = await repositories.delegation.findById('adapter-delegation');
    winningDelegation.revoke(owner);
    await repositories.delegation.save(winningDelegation, 1);
    staleDelegation.revoke(owner);
    await assert.rejects(() => repositories.delegation.save(staleDelegation, 1));
    assert.equal(staleDelegation.peekDomainEvents().length, 1);
    assert.equal((await repositories.delegation.findById('adapter-delegation')).toSnapshot().status, DelegationStatus.REVOKED);

    const stalePolicy = await repositories.policy.findById('adapter-policy');
    const winningPolicy = await repositories.policy.findById('adapter-policy');
    winningPolicy.activate(owner);
    await repositories.policy.save(winningPolicy, 1);
    stalePolicy.activate(owner);
    await assert.rejects(() => repositories.policy.save(stalePolicy, 1));
    assert.equal(stalePolicy.peekDomainEvents().length, 1);
    assert.equal((await repositories.policy.findById('adapter-policy')).getStatus(), AccessPolicyStatus.ACTIVE);

    const staleRequest = await repositories.request.findById('adapter-request');
    const winningRequest = await repositories.request.findById('adapter-request');
    winningRequest.approve(approver, 'winning approval');
    await repositories.request.save(winningRequest, 1);
    staleRequest.approve(approver, 'stale approval');
    await assert.rejects(() => repositories.request.save(staleRequest, 1));
    assert.equal(staleRequest.peekDomainEvents().length, 3);
    assert.equal((await repositories.request.findById('adapter-request')).getStatus(), AccessChangeRequestStatus.APPROVED);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});


test('primary step-down elects a new replica-set member and PCCUsers persistence recovers', async () => {
  const dbName = `pccusers_primary_failover_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const initialConnection = await mongoose.createConnection(dbUri.toString(), {
    serverSelectionTimeoutMS: 15_000, heartbeatFrequencyMS: 500,
  }).asPromise();
  let recoveredConnection;
  try {
    const before = await initialConnection.db.admin().command({ hello: 1 });
    assert.equal(before.isWritablePrimary, true);
    assert.ok(before.setName);
    await initialConnection.db.admin().command({ replSetStepDown: 5, force: true }).catch(() => undefined);
  } finally {
    await initialConnection.close();
  }

  recoveredConnection = await mongoose.createConnection(dbUri.toString(), {
    serverSelectionTimeoutMS: 20_000, heartbeatFrequencyMS: 500,
  }).asPromise();
  try {
    const after = await recoveredConnection.db.admin().command({ hello: 1 });
    assert.equal(after.isWritablePrimary, true);
    assert.equal(after.setName, 'rs0');

    const State = recoveredConnection.model('PCCUsersPrimaryFailoverState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true }, version: Number, value: String,
    }, { versionKey: false, strict: 'throw' }));
    const Events = recoveredConnection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    const aggregate = new IntegrationAggregate();
    aggregate.create('failover-stream');
    await new MongoPCCUsersAggregateCommitter(Events).commit({
      stateModel: State, aggregate, aggregateType: 'PRIMARY_FAILOVER', aggregateId: 'failover-stream',
      snapshot: { aggregateId: 'failover-stream', version: 1, value: 'committed-after-election' },
      filter: { aggregateId: 'failover-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'primary failover conflict',
    });
    assert.equal((await State.findOne({ aggregateId: 'failover-stream' }).lean()).value, 'committed-after-election');
    assert.equal(await Events.countDocuments({ aggregateType: 'PRIMARY_FAILOVER', aggregateId: 'failover-stream' }), 1);
    assert.equal(aggregate.peekDomainEvents().length, 0);
  } finally {
    await recoveredConnection.dropDatabase();
    await recoveredConnection.close();
  }
});


test('concurrent registration commands with the same idempotency key converge to one committed result', async () => {
  const dbName = `pccusers_registration_idempotency_race_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    const Registry = connection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    const Profiles = connection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
    await Promise.all([Registry.init(), Events.init(), Idempotency.init(), Profiles.init()]);
    const first = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
    const second = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
    const key = 'parallel-register-0001';
    const results = await Promise.all([
      first.registerUser('parallel-user', 'owner-1', AccountControlStatus.DISABLED, key),
      second.registerUser('parallel-user', 'owner-1', AccountControlStatus.DISABLED, key),
    ]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(await Registry.countDocuments({ userId: 'parallel-user' }), 1);
    assert.equal(await Profiles.countDocuments({ userId: 'parallel-user', status: AccountControlStatus.DISABLED }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_REGISTRY', aggregateId: 'parallel-user' }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: 'PCC_USER_REGISTER', idempotencyKey: key }), 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});


test('application command idempotency atomically couples receipt, aggregate and outbox and replays conflicts safely', async () => {
  const dbName = `pccusers_command_idempotency_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    const State = connection.model('PCCUsersIdempotencyState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    await Promise.all([State.init(), Events.init(), Idempotency.init()]);
    assert.strictEqual(State.db, Events.db);
    assert.strictEqual(Events.db, Idempotency.db);
    const committer = new MongoPCCUsersAggregateCommitter(Events, Idempotency);
    const context = {
      commandName: 'PCC_TEST_COMMAND',
      idempotencyKey: 'same-command-request-0001',
      requestFingerprint: 'a'.repeat(64),
    };

    const first = new IntegrationAggregate();
    first.create('command-stream-1');
    const firstResult = await committer.commit({
      stateModel: State, aggregate: first, aggregateType: 'COMMAND_TEST', aggregateId: 'command-stream-1',
      snapshot: { aggregateId: 'command-stream-1', version: 1, value: 'committed-once' },
      filter: { aggregateId: 'command-stream-1', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict', idempotency: context,
    });
    assert.equal(firstResult.replayed, false);
    assert.equal(first.peekDomainEvents().length, 0);

    const replay = new IntegrationAggregate();
    replay.create('command-stream-2');
    const replayResult = await committer.commit({
      stateModel: State, aggregate: replay, aggregateType: 'COMMAND_TEST', aggregateId: 'command-stream-2',
      snapshot: { aggregateId: 'command-stream-2', version: 1, value: 'must-not-write' },
      filter: { aggregateId: 'command-stream-2', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict', idempotency: context,
    });
    assert.equal(replayResult.replayed, true);
    assert.equal(replayResult.result.aggregateId, 'command-stream-1');
    assert.equal(replay.peekDomainEvents().length, 1);

    await assert.rejects(() => committer.commit({
      stateModel: State, aggregate: new IntegrationAggregate(), aggregateType: 'COMMAND_TEST', aggregateId: 'command-stream-3',
      snapshot: { aggregateId: 'command-stream-3', version: 1, value: 'conflicting-request' },
      filter: { aggregateId: 'command-stream-3', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'test conflict',
      idempotency: { ...context, requestFingerprint: 'b'.repeat(64) },
    }), error => error?.code === 'PCC_USERS_IDEMPOTENCY_CONFLICT');

    assert.equal(await State.countDocuments({}), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'COMMAND_TEST' }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: context.commandName, idempotencyKey: context.idempotencyKey }), 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});


test('PCCUsers outbox migration dry-run is read-only and apply performs verified preflight/postflight', async () => {
  const dbName = `pccusers_migration_rehearsal_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    const events = connection.db.collection('pcc_user_events');
    await connection.db.createCollection('pcc_user_events');
    await events.createIndex({ aggregateId: 1, aggregateVersion: 1 }, { unique: true, name: 'uq_pcc_user_event_aggregate_version' });
    await events.insertMany([
      { aggregateId: 'legacy-a', aggregateVersion: 1, occurredAt: new Date(), eventType: 'LEGACY_A' },
      { aggregateId: 'legacy-b', aggregateVersion: 1, occurredAt: new Date(), eventType: 'LEGACY_B' },
    ]);

    const dryRun = spawnSync(process.execPath, ['scripts/migrate-pcc-users-aggregate-outbox.mjs'], {
      encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, MONGO_URI: dbUri.toString(), PCC_USERS_MIGRATION_APPLY: '0', PCC_USERS_BACKUP_VERIFIED: '0' },
    });
    assert.equal(dryRun.status, 0, dryRun.stderr || dryRun.stdout);
    assert.equal(await events.countDocuments({ aggregateType: { $exists: true } }), 0);
    assert.ok((await events.listIndexes().toArray()).some(index => index.name === 'uq_pcc_user_event_aggregate_version'));

    const apply = spawnSync(process.execPath, ['scripts/migrate-pcc-users-aggregate-outbox.mjs'], {
      encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, MONGO_URI: dbUri.toString(), PCC_USERS_MIGRATION_APPLY: '1', PCC_USERS_BACKUP_VERIFIED: '1' },
    });
    assert.equal(apply.status, 0, apply.stderr || apply.stdout);
    assert.match(apply.stdout, /MIGRATION_SUCCESS/);
    assert.equal(await events.countDocuments({ aggregateType: 'LEGACY_PROVISIONING' }), 2);
    const indexes = await events.listIndexes().toArray();
    assert.ok(indexes.some(index => index.name === 'uq_pcc_user_event_aggregate_version_v2' && index.unique));
    assert.ok(indexes.some(index => index.name === 'ix_pcc_user_event_timeline_v2'));
    assert.ok(!indexes.some(index => index.name === 'uq_pcc_user_event_aggregate_version'));
    assert.equal(await events.countDocuments({}), 2);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});

test('PCCUsers outbox migration duplicate preflight blocks all writes before namespace changes', async () => {
  const dbName = `pccusers_migration_duplicate_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    const events = connection.db.collection('pcc_user_events');
    await connection.db.createCollection('pcc_user_events');
    await events.insertMany([
      { aggregateId: 'duplicate', aggregateVersion: 1, occurredAt: new Date(), eventType: 'LEGACY_A' },
      { aggregateId: 'duplicate', aggregateVersion: 1, occurredAt: new Date(), eventType: 'LEGACY_B' },
    ]);
    const apply = spawnSync(process.execPath, ['scripts/migrate-pcc-users-aggregate-outbox.mjs'], {
      encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, MONGO_URI: dbUri.toString(), PCC_USERS_MIGRATION_APPLY: '1', PCC_USERS_BACKUP_VERIFIED: '1' },
    });
    assert.notEqual(apply.status, 0);
    assert.match(apply.stderr, /duplicate aggregate event identity/);
    assert.equal(await events.countDocuments({ aggregateType: { $exists: true } }), 0);
    assert.equal((await events.listIndexes().toArray()).some(index => index.name === 'uq_pcc_user_event_aggregate_version_v2'), false);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});


test('concurrent application commands with the same idempotency key converge to one state and outbox commit', async () => {
  const dbName = `pccusers_command_idempotency_race_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), { serverSelectionTimeoutMS: 15_000 }).asPromise();
  try {
    const State = connection.model('PCCUsersCommandIdempotencyRaceState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true },
      version: { type: Number, required: true },
      value: { type: String, required: true },
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    await Promise.all([State.init(), Events.init(), Idempotency.init()]);
    const committer = new MongoPCCUsersAggregateCommitter(Events);
    const context = {
      commandName: 'PCC_CONCURRENT_TEST_COMMAND',
      idempotencyKey: 'concurrent-command-request-0001',
      requestFingerprint: 'c'.repeat(64),
    };
    const createCommand = () => {
      const aggregate = new IntegrationAggregate();
      aggregate.create('concurrent-command-stream');
      return {
        aggregate,
        commit: () => committer.commit({
          stateModel: State, aggregate, aggregateType: 'COMMAND_RACE_TEST', aggregateId: 'concurrent-command-stream',
          snapshot: { aggregateId: 'concurrent-command-stream', version: 1, value: 'single-commit' },
          filter: { aggregateId: 'concurrent-command-stream', version: 0 }, expectedVersion: 0, upsert: true,
          conflictCode: 'TEST_CONFLICT', conflictMessage: 'concurrent command conflict', idempotency: context,
        }),
      };
    };
    const first = createCommand();
    const second = createCommand();
    const results = await Promise.all([first.commit(), second.commit()]);
    assert.equal(results.filter(result => result.replayed === false).length, 1);
    assert.equal(results.filter(result => result.replayed === true).length, 1);
    assert.equal(await State.countDocuments({ aggregateId: 'concurrent-command-stream' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'COMMAND_RACE_TEST', aggregateId: 'concurrent-command-stream' }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: context.commandName, idempotencyKey: context.idempotencyKey }), 1);
    assert.equal([first.aggregate, second.aggregate].filter(aggregate => aggregate.peekDomainEvents().length === 0).length, 1);
    assert.equal([first.aggregate, second.aggregate].filter(aggregate => aggregate.peekDomainEvents().length === 1).length, 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});


test('socket closure during outbox insert is recovered without duplicate state or events', async () => {
  const dbName = `pccusers_socket_drop_${process.pid}_${Date.now()}`;
  const dbUri = new URL(uri); dbUri.pathname = `/${dbName}`;
  const connection = await mongoose.createConnection(dbUri.toString(), {
    serverSelectionTimeoutMS: 15_000, heartbeatFrequencyMS: 500,
  }).asPromise();
  try {
    const State = connection.model('PCCUsersSocketDropState', new mongoose.Schema({
      aggregateId: { type: String, required: true, unique: true }, version: Number, value: String,
    }, { versionKey: false, strict: 'throw' }));
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    await Promise.all([State.init(), Events.init()]);
    await connection.db.admin().command({
      configureFailPoint: 'failCommand', mode: { times: 1 },
      data: { failCommands: ['insert'], closeConnection: true },
    });

    const aggregate = new IntegrationAggregate();
    aggregate.create('socket-drop-stream');
    await new MongoPCCUsersAggregateCommitter(Events).commit({
      stateModel: State, aggregate, aggregateType: 'SOCKET_DROP_TEST', aggregateId: 'socket-drop-stream',
      snapshot: { aggregateId: 'socket-drop-stream', version: 1, value: 'committed-after-socket-recovery' },
      filter: { aggregateId: 'socket-drop-stream', version: 0 }, expectedVersion: 0, upsert: true,
      conflictCode: 'TEST_CONFLICT', conflictMessage: 'socket drop conflict',
    });
    assert.equal(await State.countDocuments({ aggregateId: 'socket-drop-stream' }), 1);
    assert.equal(await Events.countDocuments({ aggregateType: 'SOCKET_DROP_TEST', aggregateId: 'socket-drop-stream' }), 1);
    assert.equal(aggregate.peekDomainEvents().length, 0);
  } finally {
    await connection.db.admin().command({ configureFailPoint: 'failCommand', mode: 'off' }).catch(() => undefined);
    await connection.dropDatabase();
    await connection.close();
  }
});


test('identity creation survives PCC outage and durable reconciliation provisions exactly one PCC profile', async () => {
  const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10_000 }).asPromise();
  try {
    await connection.dropDatabase();
    const UserModel = connection.model(UserSchema.name, UserSchemaFactory);
    const Registry = connection.model(PCCUserRegistrySchema.name, PCCUserRegistrySchemaFactory);
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    const Profiles = connection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
    await Promise.all([UserModel.init(), Registry.init(), Events.init(), Idempotency.init(), Profiles.init()]);

    const users = new UserRepositoryImpl(UserModel);
    const user = await UserTemp.create({
      fullname: 'PCC Recovery',
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
    });
    const userId = user.getId().toString();
    await users.save(user);

    const actualPccRepository = new MongoPCCUserProvisioningRepository(Registry, Events, Idempotency, Profiles);
    let failFirstAttempt = true;
    const flakyPccRepository = {
      registerNewUser: async (userId, status) => {
        if (failFirstAttempt) {
          failFirstAttempt = false;
          const error = new Error('sensitive database diagnostics must never be persisted');
          error.code = 'PCC_DATABASE_UNAVAILABLE';
          throw error;
        }
        return actualPccRepository.registerUser(userId, 'system:user-registration', status);
      },
      findByUserId: (...args) => actualPccRepository.findByUserId(...args),
      hasAccessProfile: (...args) => actualPccRepository.hasAccessProfile(...args),
      getAccountControlProfile: (...args) => actualPccRepository.getAccountControlProfile(...args),
    };
    const worker = new PCCUserProvisioningReconciliationService(users, flakyPccRepository);

    assert.equal(await worker.runBatch(1), 0);
    let persistedUser = await UserModel.findById(userId).lean().exec();
    assert.equal(persistedUser.pccProvisioningState, 'PENDING');
    assert.equal(persistedUser.pccProvisioningAttempts, 1);
    assert.equal(persistedUser.pccProvisioningLastErrorCode, 'PCC_DATABASE_UNAVAILABLE');
    assert.equal(persistedUser.pccProvisioningLastErrorCode.includes('sensitive'), false);
    assert.equal(await Profiles.countDocuments({ userId }), 0);
    assert.equal(await Registry.countDocuments({ userId }), 0);

    // Advance the durable retry clock without waiting for wall time in this integration test.
    await UserModel.updateOne({ _id: userId }, { $set: { pccProvisioningNextAttemptAt: new Date(0) } }).exec();
    assert.equal(await worker.runBatch(1), 1);

    persistedUser = await UserModel.findById(userId).lean().exec();
    assert.equal(persistedUser.pccProvisioningState, 'READY');
    assert.equal(await Registry.countDocuments({ userId }), 1);
    assert.equal(await Profiles.countDocuments({ userId, status: 'ACTIVE' }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: 'PCC_USER_REGISTER', idempotencyKey: `register-user:${userId}` }), 1);
    assert.equal(await Events.countDocuments({ aggregateId: userId }), 2);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});
