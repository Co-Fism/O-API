import test from 'node:test';
import assert from 'node:assert/strict';
import { PCCActorContextFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/PCCActorContextFactory.ts';
import { AccessScope, AssignmentPeriod, PCC_USER_CAPABILITY_PERMISSION_MAP, PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts';

function fixture({ permissions=['pcc.users.account-status.change','pcc.users.scope.manage.users'], scopes=[{type:'RESOURCE',resource:'users',resourceId:'target-1'}], status='ACTIVE', profileVersion=2, controlVersion=2, rolePermissions=[], catalogResource, period:providedPeriod }={}) {
  const period=providedPeriod??AssignmentPeriod.create(new Date(Date.now()-60_000),null);
  const role={isActive:()=>true,getRank:()=>100,getPermissionCodes:()=>rolePermissions,getUnscopedPermissionCodes:()=>rolePermissions,getPermissionGrants:()=>[],getKey:()=> 'admin'};
  const level={isActive:()=>true,getRank:()=>30,getRoleKey:()=> 'admin'};
  const profile={
    version:profileVersion,getStatus:()=>status,
    getRoleAssignments:()=>[{roleId:'pcc.role.admin',status:'ACTIVE',period}],
    getLevelAssignments:()=>[{roleId:'pcc.role.admin',levelId:'pcc.level.admin.owner',status:'ACTIVE',period}],
    getPermissionAssignments:()=>permissions.map(code=>{
      const required=Object.values(PCC_USER_CAPABILITY_PERMISSION_MAP).find(item=>item.code===code);
      const managedResource=PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES[code];
      const resource=required?.resource??managedResource??(code.startsWith('pcc.users.')?'users':'orders');
      const selected=scopes.find(scope=>scope.resource===resource)??scopes[0];
      return {code,scope:AccessScope.create(selected.type,selected.resource,selected.resourceId),status:'ACTIVE',period};
    }),
  };
  return new PCCActorContextFactory(
    {getAccountControlProfile:async()=>({status:'ACTIVE',version:controlVersion})},
    {findByUserId:async()=>profile},
    {findById:async()=>role},
    {findById:async()=>level},
    {findActive:async code=>{
      const required=Object.values(PCC_USER_CAPABILITY_PERMISSION_MAP).find(item=>item.code===code);
      const managedResource=PCC_SCOPE_MANAGEMENT_PERMISSION_RESOURCES[code];
      const resource=required?.resource??managedResource??(code.startsWith('pcc.users.')?'users':'orders');
      return permissions.includes(code)||rolePermissions.includes(code)?{code,resource:catalogResource??resource,delegable:true,risk:'HIGH'}:null;
    }},
  );
}

test('actor authority is derived from active PCC permission assignments and bounded scope',async()=>{
  const factory=fixture();
  const actor=await factory.create('admin-1');
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus'),true);
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus',AccessScope.create('RESOURCE','users','target-1')),true);
  assert.equal(actor.authority.canManage((await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/ValueObjects/PCCUsers.value-objects.ts')).AccessScope.create('RESOURCE','users','target-1')),true);
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','users','target-2')),false);
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus',AccessScope.create('RESOURCE','users','target-2')),false);
});

test('legacy role presence cannot grant status authority without the PCC permission',async()=>{
  const factory=fixture({permissions:[]});
  const actor=await factory.create('admin-1');
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus'),false);
});

test('inactive account-control state fails closed',async()=>{
  const factory=fixture({status:'SUSPENDED'});
  await assert.rejects(()=>factory.create('admin-1'),/inconsistent|active/);
});

test('profile/control version mismatch fails closed',async()=>{
  const factory=fixture({profileVersion:2,controlVersion:3});
  await assert.rejects(()=>factory.create('admin-1'),/inconsistent/);
});

test('missing permission catalog definition fails closed',async()=>{
  const factory=fixture({permissions:['pcc.users.account-status.change']});
  factory.permissions.findActive=async()=>null;
  await assert.rejects(()=>factory.create('admin-1'),/missing or inactive permission/);
});


test('actor context fails closed when Permission catalog resource differs from assignment Scope',async()=>{
  const factory=fixture({catalogResource:'orders'});
  await assert.rejects(()=>factory.create('admin-1'),/Permission\/Scope resource mismatch/);
});


test('ordinary operation Permission grants do not create Scope Management Authority',async()=>{
  const factory=fixture({permissions:['pcc.users.account-status.change']});
  const actor=await factory.create('admin-1');
  const target=AccessScope.create('RESOURCE','users','target-1');
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus',target),true);
  assert.equal(actor.authority.canManage(target),false);
});

test('scope-management Permission is resource-specific and cannot manage another family',async()=>{
  const factory=fixture({permissions:['pcc.users.scope.manage.users']});
  const actor=await factory.create('admin-1');
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','users','target-1')),true);
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','roles','pcc.role.admin')),false);
});

test('capability Permission is bounded to its assigned scope',async()=>{
  const factory=fixture({permissions:['pcc.users.account-status.change','pcc.users.scope.manage.users']});
  const actor=await factory.create('admin-1');
  assert.equal(actor.authority.hasCapability('mayChangeAccountStatus',AccessScope.create('RESOURCE','users','target-2')),false);
});


test('Role and direct capability grants resolve only within their catalog resource and assigned scope',async()=>{
  const factory=fixture({
    permissions:['pcc.users.roles.assign','pcc.users.scope.manage.roles'],
    scopes:[
      {type:'RESOURCE',resource:'users',resourceId:'target-1'},
      {type:'PLATFORM',resource:'roles',resourceId:null},
    ],
  });
  const actor=await factory.create('admin-1');
  assert.equal(actor.authority.hasCapability('mayAssignRoles',AccessScope.create('RESOURCE','users','target-1')),true);
  assert.equal(actor.authority.hasCapability('mayAssignRoles',AccessScope.create('RESOURCE','users','target-2')),false);
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','roles','pcc.role.admin')),true);
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','levels','pcc.level.admin.owner')),false);
});


test('expired capability and Scope Management assignments produce no authority',async()=>{
  const now=Date.now();
  const expired=AssignmentPeriod.create(new Date(now-60_000),new Date(now-1_000));
  const factory=fixture({
    permissions:['pcc.users.roles.assign','pcc.users.scope.manage.roles'],
    scopes:[{type:'PLATFORM',resource:'roles',resourceId:null}],
    period:expired,
  });
  const actor=await factory.create('admin-1',new Date(now));
  assert.equal(actor.authority.hasCapability('mayAssignRoles',AccessScope.create('RESOURCE','users','target-1')),false);
  assert.equal(actor.authority.canManage(AccessScope.create('RESOURCE','roles','pcc.role.admin')),false);
});
