import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  AccessScope,
  ActorContext,
  AuthorityCeiling,
  PCCUsersDomainException,
  UserId,
  RoleId,
  LevelId,
  PermissionGrant,
  PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { NPCCStandardCatalogSeeder } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/NPCCStandardCatalogSeeder.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { MongoRoleDefinitionRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoRoleDefinition.repository.ts';
import { MongoLevelDefinitionRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoLevelDefinition.repository.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { PCCRoleDefinitionSchema, PCCRoleDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCRoleDefinition.schema.ts';
import { PCCLevelDefinitionSchema, PCCLevelDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCLevelDefinition.schema.ts';

const uri = process.env.PCC_USERS_MONGO_URI;
if (!uri) {
  throw new Error('PCC_USERS_MONGO_URI is required; PCCUsers integration tests must never be silently skipped.');
}

function createActor() {
  const scopes=[AccessScope.create('PLATFORM','*')];
  const permissionGrants=[
    PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayManageRoleDefinitions.code,scope:AccessScope.create('PLATFORM','roles'),source:'DIRECT'}),
    PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayManageLevelDefinitions.code,scope:AccessScope.create('PLATFORM','levels'),source:'DIRECT'}),
  ];
  return new ActorContext(
    UserId.create('npcc-catalog-integration-owner'),
    AuthorityCeiling.create({
      maxRoleRank:100,maxLevelRank:40,scopes,permissionGrants,
      mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayAppointAdmins:false,
    }),
    new Date(),
  );
}

test('NPCC standard catalog persists through Mongo repositories, replays idempotently and detects drift', async () => {
  const dbUri = new URL(uri);
  const baseName = dbUri.pathname.startsWith('/') ? dbUri.pathname.slice(1) : (dbUri.pathname || 'pccusers_test');
  dbUri.pathname = `/${baseName}_npcc_catalog_${process.pid}_${Date.now()}`;
  const connection = await mongoose.createConnection(dbUri.toString(), {
    serverSelectionTimeoutMS: 10_000,
  }).asPromise();

  try {
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Roles = connection.model(PCCRoleDefinitionSchema.name, PCCRoleDefinitionSchemaFactory);
    const Levels = connection.model(PCCLevelDefinitionSchema.name, PCCLevelDefinitionSchemaFactory);
    await Promise.all([Events.init(), Roles.init(), Levels.init()]);

    const committer = new MongoPCCUsersAggregateCommitter(Events);
    const roleRepository = new MongoRoleDefinitionRepository(Roles, committer);
    const levelRepository = new MongoLevelDefinitionRepository(Levels, committer);
    const seeder = new NPCCStandardCatalogSeeder(roleRepository, levelRepository);
    const actor = createActor();

    const first = await seeder.execute(actor);
    assert.deepEqual(first, {
      createdRoles: 7,
      unchangedRoles: 0,
      createdLevels: 18,
      unchangedLevels: 0,
    });
    assert.equal(await Roles.countDocuments({}), 7);
    assert.equal(await Levels.countDocuments({}), 18);
    assert.equal(await Events.countDocuments({ aggregateType: 'ROLE_DEFINITION' }), 7);
    assert.equal(await Events.countDocuments({ aggregateType: 'LEVEL_DEFINITION' }), 18);

    const second = await seeder.execute(actor);
    assert.deepEqual(second, {
      createdRoles: 0,
      unchangedRoles: 7,
      createdLevels: 0,
      unchangedLevels: 18,
    });
    assert.equal(await Roles.countDocuments({}), 7);
    assert.equal(await Levels.countDocuments({}), 18);
    assert.equal(await Events.countDocuments({ aggregateType: 'ROLE_DEFINITION' }), 7);
    assert.equal(await Events.countDocuments({ aggregateType: 'LEVEL_DEFINITION' }), 18);

    const adminRole = await Roles.findOne({ key: 'admin' }).lean().exec();
    const sellerRole = await Roles.findOne({ key: 'seller' }).lean().exec();
    const botRole = await Roles.findOne({ key: 'bot' }).lean().exec();
    const developerRole = await Roles.findOne({ key: 'developer' }).lean().exec();
    assert.equal(adminRole.adminRole, true);
    assert.equal(adminRole.assignable, true);
    assert.equal(sellerRole.assignable, false);
    assert.equal(botRole.assignable, false);
    assert.equal(developerRole.assignable, false);

    const customerLevel = await Levels.findOne({ key: 'customer.new' }).lean().exec();
    const sellerLevel = await Levels.findOne({ key: 'seller.new' }).lean().exec();
    assert.equal(customerLevel.roleKey, 'customer');
    assert.equal(sellerLevel.roleKey, 'seller');

    await Roles.updateOne({ key: 'bot' }, { $set: { assignable: true } }).exec();
    await assert.rejects(
      () => roleRepository.findById(RoleId.create('pcc.role.bot')),
      error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT',
    );
    await Roles.updateOne({ key: 'bot' }, { $set: { assignable: false } }).exec();

    await Roles.updateOne({ key: 'admin' }, { $set: { rank: 10 } }).exec();
    await assert.rejects(
      () => roleRepository.findById(RoleId.create('pcc.role.admin')),
      error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT',
    );
    await Roles.updateOne({ key: 'admin' }, { $set: { rank: 100 } }).exec();

    await Levels.updateOne({ key: 'admin.owner' }, { $set: { rank: 10 } }).exec();
    await assert.rejects(
      () => levelRepository.findById(LevelId.create('pcc.level.admin.owner')),
      error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_INVALID_STANDARD_LEVEL_SNAPSHOT',
    );
    await Levels.updateOne({ key: 'admin.owner' }, { $set: { rank: 40 } }).exec();

    await Roles.updateOne({ key: 'admin' }, { $set: { name: 'Tampered Admin' } }).exec();
    await assert.rejects(
      () => seeder.execute(actor),
      error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_NPCC_CATALOG_DRIFT',
    );
    assert.equal((await Roles.findOne({ key: 'admin' }).lean().exec()).name, 'Tampered Admin');
    assert.equal(await Roles.countDocuments({}), 7);
    assert.equal(await Levels.countDocuments({}), 18);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});
