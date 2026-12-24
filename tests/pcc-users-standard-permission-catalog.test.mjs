import test from 'node:test';
import assert from 'node:assert/strict';
import { NPCCStandardPermissionCatalogSeeder } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/NPCCStandardPermissionCatalogSeeder.ts';
import { NPCC_STANDARD_PERMISSIONS } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Catalog/NPCCStandardAccessCatalog.ts';
import { PermissionDefinition } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Entities/PCCUsers.entities.ts';
import { PermissionRisk } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Enums/PCCUsers.enums.ts';
import { AccessScope, ActorContext, AuthorityCeiling, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP, UserId } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts';

function bootstrapActor(overrides={}) {
  const scope=AccessScope.create('PLATFORM','permissions');
  const capabilities={mayManagePermissionCatalog:true,mayManageSystemPermissions:true,...overrides};
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,definition])=>PermissionGrant.create({permissionCode:definition.code,scope,source:'DIRECT'}));
  return new ActorContext(UserId.create('bootstrap-owner'),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:100,permissionGrants,scopes:[scope],...capabilities,
  }),new Date());
}

function memoryCatalog() {
  const records=new Map();
  return {
    records,
    async findByCode(code) { return records.get(code.getValue())??null; },
    async findActive(code) { const item=records.get(code);return item?.isActive()?{code,resource:item.resource,delegable:item.delegable,risk:item.risk}:null; },
    async listActive() { return [...records.values()].filter(item=>item.isActive()); },
    async save(definition,expectedVersion=0) {
      const code=definition.code.getValue(),existing=records.get(code);
      assert.equal(existing?.version??0,expectedVersion);
      records.set(code,PermissionDefinition.restore(definition.toSnapshot()));
    },
  };
}

test('trusted NPCC Permission seeding creates canonical definitions and is idempotent',async()=>{
  const catalog=memoryCatalog();
  const seeder=new NPCCStandardPermissionCatalogSeeder(catalog);
  const first=await seeder.execute(bootstrapActor());
  assert.deepEqual(first,{created:NPCC_STANDARD_PERMISSIONS.length,unchanged:0});
  assert.equal(catalog.records.size,NPCC_STANDARD_PERMISSIONS.length);
  const second=await seeder.execute(bootstrapActor());
  assert.deepEqual(second,{created:0,unchanged:NPCC_STANDARD_PERMISSIONS.length});
});

test('standard Permission seeding fails closed without catalog capability or managed scope',async()=>{
  const catalog=memoryCatalog();
  const seeder=new NPCCStandardPermissionCatalogSeeder(catalog);
  await assert.rejects(()=>seeder.execute(bootstrapActor({mayManagePermissionCatalog:false})),error=>error.code==='PCC_USERS_STANDARD_PERMISSION_SEED_DENIED');
  assert.equal(catalog.records.size,0);
});

test('standard Permission seeding detects immutable catalog drift without overwriting it',async()=>{
  const catalog=memoryCatalog();
  const first=NPCC_STANDARD_PERMISSIONS[0];
  const drifted=PermissionDefinition.restore({
    code:first.code,resource:'wrong-resource',action:first.action,risk:PermissionRisk.HIGH,
    delegable:true,systemOwned:false,active:true,version:1,
  });
  catalog.records.set(first.code,drifted);
  const seeder=new NPCCStandardPermissionCatalogSeeder(catalog);
  await assert.rejects(()=>seeder.execute(bootstrapActor()),error=>error.code==='PCC_USERS_STANDARD_PERMISSION_CATALOG_DRIFT');
  assert.equal(catalog.records.get(first.code).resource,'wrong-resource');
  assert.equal(catalog.records.size,1);
});
