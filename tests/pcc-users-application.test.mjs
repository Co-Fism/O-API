import test from 'node:test';
import assert from 'node:assert/strict';
import { GrantUserPermissionUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/GrantUserPermission.use-case.ts';
import { ReplaceRolePermissionsUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/ReplaceRolePermissions.use-case.ts';
import { CreateAccessPolicyUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/CreateAccessPolicy.use-case.ts';
import { ChangeUserAccountControlStatusUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/ChangeUserAccountControlStatus.use-case.ts';
import { GetUserAccountControlStatusHistoryUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/GetUserAccountControlStatusHistory.use-case.ts';
import { toAccountControlStatus } from '../src/Modules/User/Application/Mappers/UserAccountControlStatus.mapper.ts';
import { UserStatus } from '../src/Modules/User/Domain/Enums/Status.enum.ts';
import { PermissionCatalogValidator } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Services/PCCUsers.domain-services.ts';
import { AccessScope, AccountControlStatus, ActorContext, AuthorityCeiling, PermissionGrant, UserAccessProfile, UserId, FixedClock, RoleDefinition, RoleKind, AccessPolicy, PCC_USER_CAPABILITY_PERMISSION_MAP } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

const userId=UserId.create('target-user');
const appScopes=[AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','permissions'),AccessScope.create('PLATFORM','access-policies'),AccessScope.create('PLATFORM','roles'),AccessScope.create('TENANT','orders','tenant-1')];
const appCapabilities={mayGrantPermissions:true,mayProvisionUserAccessProfile:true,mayManageAccessPolicies:true};
const appCapabilityGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
  .filter(([key])=>appCapabilities[key]===true)
  .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:appScopes.find(scope=>scope.resource===required.resource),source:'DIRECT'}));
const actor=new ActorContext(UserId.create('admin'),AuthorityCeiling.create({
  maxRoleRank:10,maxLevelRank:10,...appCapabilities,permissionCodes:['orders.read'],
  permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1'),source:'DIRECT'}),...appCapabilityGrants],
  scopes:appScopes,
}),new Date());
const scope=AccessScope.create('TENANT','orders','tenant-1');
const idempotency={find:async()=>null};

test('permission grant use case rejects unknown or non-delegable catalog entries before persistence',async()=>{
  const profile=UserAccessProfile.create('target-user',actor, 'ACTIVE');let saves=0;
  const repo={findByUserId:async()=>profile,saveIdempotent:async()=>{saves++;}};
  const validator=new PermissionCatalogValidator({findActive:async()=>null});
  const usecase=new GrantUserPermissionUseCase(repo,validator,idempotency,new FixedClock(Date.parse('2026-01-01T00:00:00Z')));
  await assert.rejects(()=>usecase.execute({userId:'target-user',permissionCode:'orders.read',scope,actor,idempotencyKey:'grant-test-key-0001'}),e=>e.code==='PCC_USERS_PERMISSION_NOT_ASSIGNABLE');
  assert.equal(saves,0);
});

test('permission grant use case validates catalog, then persists with optimistic version',async()=>{
  const profile=UserAccessProfile.create('target-user',actor, 'ACTIVE');let savedVersion=-1;
  const repo={findByUserId:async()=>profile,saveIdempotent:async(p,expected)=>{savedVersion=expected;assert.equal(p.version,2);return {replayed:false,result:{snapshot:p.toSnapshot()}};}};
  const validator=new PermissionCatalogValidator({findActive:async(code)=>({code,resource:'orders',delegable:true,risk:'LOW'})});
  const usecase=new GrantUserPermissionUseCase(repo,validator,idempotency,new FixedClock(Date.parse('2026-01-01T00:00:00Z')));
  await usecase.execute({userId:'target-user',permissionCode:'orders.read',scope,actor,idempotencyKey:'grant-test-key-0002'});
  assert.equal(savedVersion,1);
  assert.equal(profile.getPermissionAssignments().length,1);
});

const roleCapabilities={mayManageRoleDefinitions:true,mayCreateCustomRoles:true};
const roleCapabilityGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
  .filter(([key])=>roleCapabilities[key]===true)
  .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:AccessScope.create('PLATFORM',required.resource),source:'DIRECT'}));
const roleActor=new ActorContext(UserId.create('role-admin'),AuthorityCeiling.create({
  maxRoleRank:10,maxLevelRank:10,...roleCapabilities,permissionCodes:['orders.read'],
  permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1'),source:'DIRECT'}),...roleCapabilityGrants],
  scopes:[AccessScope.create('PLATFORM','roles'),AccessScope.create('PLATFORM','permissions'),AccessScope.create('TENANT','orders','tenant-1')],
}),new Date());

test('Role permission replacement validates the trusted catalog before saving',async()=>{
  const role=RoleDefinition.create({id:'role-1',key:'role.one',name:'Role One',kind:RoleKind.CUSTOM,rank:1,createdBy:'role-admin'},roleActor);
  let saves=0;
  const repo={findById:async()=>role,saveIdempotent:async()=>{saves++;}};
  const catalog=new PermissionCatalogValidator({findActive:async()=>null});
  const usecase=new ReplaceRolePermissionsUseCase(repo,catalog,idempotency);
  await assert.rejects(()=>usecase.execute({roleId:'role-1',permissionGrants:[{permissionCode:'orders.read',scope}],actor:roleActor,idempotencyKey:'replace-role-test-0001'}),e=>e.code==='PCC_USERS_PERMISSION_NOT_ASSIGNABLE');
  assert.equal(saves,0);
  await assert.rejects(()=>usecase.execute({roleId:'role-1',permissionCodes:['orders.read'],actor:roleActor,idempotencyKey:'replace-role-test-unscoped'}),e=>e.code==='PCC_USERS_ROLE_PERMISSION_SCOPE_REQUIRED');
});

test('Role permission replacement persists only catalog-approved permissions with expected version',async()=>{
  const role=RoleDefinition.create({id:'role-2',key:'role.two',name:'Role Two',kind:RoleKind.CUSTOM,rank:1,createdBy:'role-admin'},roleActor);
  let expectedVersion=-1;
  const repo={findById:async()=>role,saveIdempotent:async(entity,expected)=>{expectedVersion=expected;assert.deepEqual(entity.getPermissionCodes(),['orders.read']);return {replayed:false,result:{snapshot:entity.toSnapshot()}};}};
  const catalog=new PermissionCatalogValidator({findActive:async(code)=>({code,resource:'orders',delegable:true,risk:'LOW'})});
  const usecase=new ReplaceRolePermissionsUseCase(repo,catalog,idempotency);
  await usecase.execute({roleId:'role-2',permissionGrants:[{permissionCode:'orders.read',scope}],actor:roleActor,idempotencyKey:'replace-role-test-0002'});
  assert.equal(expectedVersion,1);
  assert.equal(role.version,2);
});

test('Role permission replacement cannot combine a grant with an unrelated Scope',async()=>{
  const role=RoleDefinition.create({id:'role-3',key:'role.three',name:'Role Three',kind:RoleKind.CUSTOM,rank:1,createdBy:'role-admin'},roleActor);
  let saves=0;
  const repo={findById:async()=>role,saveIdempotent:async()=>{saves++;}};
  const catalog=new PermissionCatalogValidator({findActive:async(code)=>({code,resource:'orders',delegable:true,risk:'LOW'})});
  const usecase=new ReplaceRolePermissionsUseCase(repo,catalog,idempotency);
  const otherScope=AccessScope.create('TENANT','orders','tenant-2');
  await assert.rejects(()=>usecase.execute({roleId:'role-3',permissionGrants:[{permissionCode:'orders.read',scope:otherScope}],actor:roleActor,idempotencyKey:'replace-role-test-cross-scope'}),e=>e.code==='PCC_USERS_ROLE_PERMISSION_CEILING');
  assert.equal(saves,0);
});

test('permission grant use case rejects a Scope for a different catalog resource',async()=>{
  const profile=UserAccessProfile.create('target-user',actor,'ACTIVE');
  let saves=0;
  const repo={findByUserId:async()=>profile,saveIdempotent:async()=>{saves++;}};
  const validator=new PermissionCatalogValidator({findActive:async code=>({code,resource:'users',delegable:true,risk:'LOW'})});
  const usecase=new GrantUserPermissionUseCase(repo,validator,idempotency);
  await assert.rejects(()=>usecase.execute({
    userId:'target-user',permissionCode:'orders.read',scope,actor,idempotencyKey:'grant-resource-mismatch-0001',
  }),e=>e.code==='PCC_USERS_PERMISSION_SCOPE_RESOURCE_MISMATCH');
  assert.equal(saves,0);
});

test('AccessPolicy command rejects grants whose Scope resource differs from the catalog',async()=>{
  let saves=0;
  const repo={saveIdempotent:async()=>{saves++;}};
  const catalog=new PermissionCatalogValidator({findActive:async code=>({code,resource:'users',delegable:true,risk:'LOW'})});
  const usecase=new CreateAccessPolicyUseCase(repo,catalog,idempotency);
  await assert.rejects(()=>usecase.execute({
    id:'policy-resource-mismatch',name:'Mismatched policy',priority:1,createdBy:'admin',actor,
    idempotencyKey:'create-policy-resource-mismatch-0001',
    rules:[{permissionCodes:['orders.read'],permissionGrants:[{permissionCode:'orders.read',scope}],resource:'orders',effect:'ALLOW',scopes:[scope]}],
  }),e=>e.code==='PCC_USERS_PERMISSION_SCOPE_RESOURCE_MISMATCH');
  assert.equal(saves,0);
});

test('AccessPolicy command rejects legacy detached lists without persisting or inferring grants',async()=>{
  let saves=0;
  const repo={saveIdempotent:async()=>{saves++;}};
  const catalog=new PermissionCatalogValidator({findActive:async code=>({code,resource:'orders',delegable:true,risk:'LOW'})});
  const usecase=new CreateAccessPolicyUseCase(repo,catalog,idempotency);
  await assert.rejects(()=>usecase.execute({
    id:'policy-unscoped',name:'Unscoped policy',priority:1,createdBy:'admin',actor,
    idempotencyKey:'create-policy-unscoped-0001',
    rules:[{permissionCodes:['orders.read'],resource:'orders',effect:'ALLOW',scopes:[scope]}],
  }),e=>e.code==='PCC_USERS_INVALID_POLICY_RULE');
  assert.equal(saves,0);
});

test('AccessPolicy ALLOW rules require assignable catalog permissions before persistence',async()=>{
  let saves=0;
  const repo={save:async()=>{saves++;}};
  const catalog=new PermissionCatalogValidator({findActive:async(code)=>({code,resource:'orders',delegable:false,risk:'CRITICAL'})});
  const usecase=new CreateAccessPolicyUseCase(repo,catalog,idempotency);
  await assert.rejects(()=>usecase.execute({id:'policy-allow',name:'Allow critical',priority:1,createdBy:'admin',actor,idempotencyKey:'create-policy-test-0001',rules:[{permissionCodes:['orders.read'],permissionGrants:[{permissionCode:'orders.read',scope}],resource:'orders',effect:'ALLOW',scopes:[scope]}]}),e=>e.code==='PCC_USERS_PERMISSION_NOT_ASSIGNABLE');
  assert.equal(saves,0);
});

test('AccessPolicy DENY rules may reference known non-delegable permissions',async()=>{
  let saved=false;
  const repo={saveIdempotent:async(policy,expected)=>{saved=true;assert.equal(expected,0);assert.equal(policy.getStatus(),'DRAFT');return {replayed:false,result:{snapshot:policy.toSnapshot()}};}};
  const catalog=new PermissionCatalogValidator({findActive:async(code)=>({code,resource:'orders',delegable:false,risk:'CRITICAL'})});
  const usecase=new CreateAccessPolicyUseCase(repo,catalog,idempotency);
  await usecase.execute({id:'policy-deny',name:'Deny critical',priority:1,createdBy:'admin',actor,idempotencyKey:'create-policy-test-0002',rules:[{permissionCodes:['orders.read'],permissionGrants:[{permissionCode:'orders.read',scope}],resource:'orders',effect:'DENY',scopes:[scope]}]});
  assert.equal(saved,true);
});


test('permission grant idempotent replay short-circuits domain mutation and repository access', async () => {
  let profileReads = 0;
  let catalogReads = 0;
  const repo = { findByUserId: async () => { profileReads++; return null; }, saveIdempotent: async () => { throw new Error('must not save on replay'); } };
  const catalog = new PermissionCatalogValidator({ findActive: async () => { catalogReads++; return null; } });
  const replayStore = { find: async () => ({ requestFingerprint: 'stored', result: {} }) };
  const usecase = new GrantUserPermissionUseCase(repo, catalog, replayStore);
  await usecase.execute({ userId: 'target-user', permissionCode: 'orders.read', scope, actor, idempotencyKey: 'grant-replay-test-0001' });
  assert.equal(profileReads, 0);
  assert.equal(catalogReads, 0);
});

test('idempotency key reuse with a different request is rejected before repository access', async () => {
  let profileReads = 0;
  const conflict = new Error('conflicting request');
  Object.assign(conflict, { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
  const repo = { findByUserId: async () => { profileReads++; return null; }, saveIdempotent: async () => undefined };
  const catalog = new PermissionCatalogValidator({ findActive: async code => ({ code, resource:'orders', delegable: true, risk: 'LOW' }) });
  const usecase = new GrantUserPermissionUseCase(repo, catalog, { find: async () => { throw conflict; } });
  await assert.rejects(
    () => usecase.execute({ userId: 'target-user', permissionCode: 'orders.read', scope, actor, idempotencyKey: 'grant-conflict-test-0001' }),
    error => error?.code === 'PCC_USERS_IDEMPOTENCY_CONFLICT',
  );
  assert.equal(profileReads, 0);
});

test('access policy command replay restores the original generated policy identity', async () => {
  const rules = [{ permissionCodes: ['orders.read'], permissionGrants:[{permissionCode:'orders.read',scope}], resource: 'orders', effect: 'DENY', scopes: [scope] }];
  const original = AccessPolicy.create({ id: 'policy-original', name: 'Replay Policy', priority: 2, createdBy: 'admin', rules }, actor);
  let saves = 0;
  let catalogReads = 0;
  const repo = { saveIdempotent: async () => { saves++; throw new Error('must not save on replay'); } };
  const catalog = new PermissionCatalogValidator({ findActive: async code => { catalogReads++; return { code, resource:'orders', delegable: false, risk: 'CRITICAL' }; } });
  const usecase = new CreateAccessPolicyUseCase(repo, catalog, {
    find: async () => ({ requestFingerprint: 'stored', result: { snapshot: original.toSnapshot() } }),
  });
  const replay = await usecase.execute({
    name: 'Replay Policy', priority: 2, createdBy: 'admin', actor,
    idempotencyKey: 'policy-replay-test-0001', rules,
  });
  assert.equal(replay.id, 'policy-original');
  assert.equal(saves, 0);
  assert.equal(catalogReads, 0);
});


const statusActor = new ActorContext(UserId.create('status-admin'), AuthorityCeiling.create({
  maxRoleRank: 10, maxLevelRank: 10, mayChangeAccountStatus: true, mayProvisionUserAccessProfile: true,
  permissionGrants:[
    PermissionGrant.create({permissionCode:'pcc.users.account-status.change',scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'}),
    PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayProvisionUserAccessProfile.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'}),
  ],
  scopes: [AccessScope.create('PLATFORM', 'users')],
}), new Date());

test('account-control status use case persists a scoped transition with optimistic version and idempotency', async () => {
  const profile = UserAccessProfile.create('status-target', statusActor, AccountControlStatus.ACTIVE);
  let expectedVersion = -1;
  let savedContext;
  const repo = {
    findByUserId: async () => profile,
    saveIdempotent: async (aggregate, expected, context) => {
      expectedVersion = expected;
      savedContext = context;
      assert.equal(aggregate.getStatus(), AccountControlStatus.SUSPENDED);
      assert.equal(aggregate.version, expected + 1);
      return { replayed: false, result: { snapshot: aggregate.toSnapshot() } };
    },
  };
  const usecase = new ChangeUserAccountControlStatusUseCase(repo, idempotency);
  const result = await usecase.execute({
    userId: 'status-target', status: AccountControlStatus.SUSPENDED,
    reason: 'Security review', actor: statusActor, idempotencyKey: 'status-change-test-001', expectedVersion: 1,
  });
  assert.equal(expectedVersion, 1);
  assert.equal(savedContext.commandName, 'PCC_USER_ACCOUNT_CONTROL_STATUS_CHANGE');
  assert.equal(result.profile.status, AccountControlStatus.SUSPENDED);
  assert.equal(result.replayed, false);
});

test('account-control status use case fails closed when the target profile is missing', async () => {
  let saves = 0;
  const usecase = new ChangeUserAccountControlStatusUseCase({
    findByUserId: async () => null,
    saveIdempotent: async () => { saves++; },
  }, idempotency);
  await assert.rejects(() => usecase.execute({
    userId: 'missing-target', status: AccountControlStatus.SUSPENDED,
    reason: 'Security review', actor: statusActor, idempotencyKey: 'status-change-test-002', expectedVersion: 1,
  }), error => error.code === 'PCC_USERS_PROFILE_NOT_FOUND');
  assert.equal(saves, 0);
});

test('account-control status command replay returns the committed snapshot without repository access', async () => {
  let profileReads = 0;
  const storedSnapshot = { userId: 'status-target', status: AccountControlStatus.SUSPENDED, roles: [], levels: [], permissions: [], version: 2 };
  const receiptStore = { find: async () => ({ requestFingerprint: 'stored', result: { snapshot: storedSnapshot } }) };
  const usecase = new ChangeUserAccountControlStatusUseCase({
    findByUserId: async () => { profileReads++; return null; },
    saveIdempotent: async () => { throw new Error('must not save on replay'); },
  }, receiptStore);
  const result = await usecase.execute({
    userId: 'status-target', status: AccountControlStatus.SUSPENDED,
    reason: 'Security review', actor: statusActor, idempotencyKey: 'status-change-test-003', expectedVersion: 1,
  });
  assert.equal(result.replayed, true);
  assert.deepEqual(result.profile, storedSnapshot);
  assert.equal(profileReads, 0);
});

test('account-control status command rejects missing reasons before repository access', async () => {
  let profileReads = 0;
  const usecase = new ChangeUserAccountControlStatusUseCase({
    findByUserId: async () => { profileReads++; return null; },
    saveIdempotent: async () => undefined,
  }, idempotency);
  await assert.rejects(() => usecase.execute({
    userId: 'status-target', status: AccountControlStatus.SUSPENDED,
    reason: ' ', actor: statusActor, idempotencyKey: 'status-change-test-004', expectedVersion: 1,
  }), error => error.code === 'PCC_USERS_STATUS_REASON_INVALID');
  assert.equal(profileReads, 0);
});


test('account-control history query uses bounded descending version pagination', async () => {
  let received;
  const expected = [{
    eventId: 'event-2', aggregateVersion: 4, actorId: 'admin',
    previousStatus: 'ACTIVE', currentStatus: 'SUSPENDED',
    reason: 'Security review', occurredAt: new Date('2026-12-09T10:00:00Z'),
  }];
  const usecase = new GetUserAccountControlStatusHistoryUseCase({
    listByUserId: async (userId, options) => { received = { userId, options }; return expected; },
  });
  const result = await usecase.execute({ userId: 'history-target', beforeVersion: 8, limit: 10 });
  assert.equal(received.userId, 'history-target');
  assert.deepEqual(received.options, { beforeVersion: 8, limit: 10 });
  assert.deepEqual(result, expected);
});

test('account-control history query rejects unbounded or invalid pagination', async () => {
  let reads = 0;
  const usecase = new GetUserAccountControlStatusHistoryUseCase({
    listByUserId: async () => { reads++; return []; },
  });
  assert.throws(() => usecase.execute({ userId: 'history-target', limit: 101 }));
  assert.throws(() => usecase.execute({ userId: 'history-target', beforeVersion: 0 }));
  assert.equal(reads, 0);
});


test('legacy User statuses map explicitly to fail-closed PCC account-control statuses', () => {
  assert.equal(toAccountControlStatus(UserStatus.ACTIVE), AccountControlStatus.ACTIVE);
  assert.equal(toAccountControlStatus(UserStatus.BLOCKED), AccountControlStatus.LOCKED);
  assert.equal(toAccountControlStatus(UserStatus.SUSPENDED), AccountControlStatus.SUSPENDED);
  assert.equal(toAccountControlStatus(UserStatus.INACTIVE), AccountControlStatus.DISABLED);
  assert.equal(toAccountControlStatus(UserStatus.PENDING), AccountControlStatus.DISABLED);
  assert.equal(toAccountControlStatus(UserStatus.DELETED), AccountControlStatus.DELETED);
});
