import test from 'node:test';
import assert from 'node:assert/strict';
import { GrantUserPermissionUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/GrantUserPermission.use-case.ts';
import { PermissionCatalogValidator } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Services/PCCUsers.domain-services.ts';
import { AccessScope, ActorContext, AuthorityCeiling, UserAccessProfile, UserId, FixedClock } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

const userId=UserId.create('target-user');
const actor=new ActorContext(UserId.create('admin'),AuthorityCeiling.create({
  maxRoleRank:10,maxLevelRank:10,mayGrantPermissions:true,mayProvisionUserAccessProfile:true,permissionCodes:['orders.read'],
  scopes:[AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','permissions'),AccessScope.create('TENANT','orders','tenant-1')],
}),new Date());
const scope=AccessScope.create('TENANT','orders','tenant-1');

test('permission grant use case rejects unknown or non-delegable catalog entries before persistence',async()=>{
  const profile=UserAccessProfile.create('target-user',actor);let saves=0;
  const repo={findByUserId:async()=>profile,save:async()=>{saves++;}};
  const validator=new PermissionCatalogValidator({findActive:async()=>null});
  const usecase=new GrantUserPermissionUseCase(repo,validator,new FixedClock(Date.parse('2026-01-01T00:00:00Z')));
  await assert.rejects(()=>usecase.execute({userId:'target-user',permissionCode:'orders.read',scope,actor}),e=>e.code==='PCC_USERS_PERMISSION_NOT_ASSIGNABLE');
  assert.equal(saves,0);
});

test('permission grant use case validates catalog, then persists with optimistic version',async()=>{
  const profile=UserAccessProfile.create('target-user');let savedVersion=-1;
  const repo={findByUserId:async()=>profile,save:async(p,expected)=>{savedVersion=expected;assert.equal(p.version,2);}};
  const validator=new PermissionCatalogValidator({findActive:async(code)=>({code,delegable:true,risk:'LOW'})});
  const usecase=new GrantUserPermissionUseCase(repo,validator,new FixedClock(Date.parse('2026-01-01T00:00:00Z')));
  await usecase.execute({userId:'target-user',permissionCode:'orders.read',scope,actor});
  assert.equal(savedVersion,1);
  assert.equal(profile.getPermissionAssignments().length,1);
});
