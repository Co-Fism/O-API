import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { NPCCStandardPermissionCatalogSeeder } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/NPCCStandardPermissionCatalogSeeder.ts';
import { NPCC_STANDARD_PERMISSIONS } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Catalog/NPCCStandardAccessCatalog.ts';
import { AccessScope, ActorContext, AuthorityCeiling, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP, UserId } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts';
import { PCCPermissionCatalogSchema,PCCPermissionCatalogSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCPermissionCatalog.schema.ts';
import { PCCUserEventSchema,PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { MongoPermissionCatalogRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPermissionCatalog.repository.ts';

const uri=process.env.PCC_USERS_MONGO_URI;
if(!uri) throw new Error('PCC_USERS_MONGO_URI is required; PCCUsers integration tests must never be silently skipped.');

function bootstrapActor(){
  const scope=AccessScope.create('PLATFORM','permissions');
  const capabilities={mayManagePermissionCatalog:true,mayManageSystemPermissions:true};
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope,source:'DIRECT'}));
  return new ActorContext(UserId.create('bootstrap-owner'),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:100,permissionGrants,scopes:[scope],...capabilities,
  }),new Date());
}

test('NPCC standard Permission catalog seeding persists atomically, replays idempotently and detects drift',async()=>{
  const dbUri=new URL(uri);
  const baseName=dbUri.pathname.startsWith('/')?dbUri.pathname.slice(1):(dbUri.pathname||'pccusers_test');
  dbUri.pathname=`/${baseName}_npcc_permissions_${process.pid}_${Date.now()}`;
  const connection=await mongoose.createConnection(dbUri.toString(),{serverSelectionTimeoutMS:10_000}).asPromise();
  try{
    const Events=connection.model(PCCUserEventSchema.name,PCCUserEventSchemaFactory);
    const Catalog=connection.model(PCCPermissionCatalogSchema.name,PCCPermissionCatalogSchemaFactory);
    await Promise.all([Events.init(),Catalog.init()]);
    const committer=new MongoPCCUsersAggregateCommitter(Events);
    const repository=new MongoPermissionCatalogRepository(Catalog,committer);
    const seeder=new NPCCStandardPermissionCatalogSeeder(repository);
    const actor=bootstrapActor();
    const first=await seeder.execute(actor);
    assert.deepEqual(first,{created:NPCC_STANDARD_PERMISSIONS.length,unchanged:0});
    assert.equal(await Catalog.countDocuments({}),NPCC_STANDARD_PERMISSIONS.length);
    const second=await seeder.execute(actor);
    assert.deepEqual(second,{created:0,unchanged:NPCC_STANDARD_PERMISSIONS.length});
    const scopePermission=await repository.findByCode((await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts')).PermissionCode.create('pcc.users.scope.manage.roles'));
    assert.equal(scopePermission?.resource,'roles');
    assert.equal(scopePermission?.delegable,true);
    await Catalog.updateOne({code:'pcc.users.scope.manage.roles'},{$set:{resource:'users'}}).exec();
    await assert.rejects(()=>seeder.execute(actor),error=>error.code==='PCC_USERS_STANDARD_PERMISSION_CATALOG_DRIFT');
    assert.equal((await Catalog.findOne({code:'pcc.users.scope.manage.roles'}).lean().exec()).resource,'users');
  }finally{
    await connection.dropDatabase().catch(()=>undefined);
    await connection.close();
  }
});
