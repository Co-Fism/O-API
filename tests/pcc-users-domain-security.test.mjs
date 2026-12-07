import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AccessChangeRequest, AccessPolicy, AccessScope, ActorContext, AssignmentPeriod,
  AuthorityCeiling, DelegationGrant, PermissionCode, UserGroup, UserId,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

const actor=(id,capabilities={})=>new ActorContext(UserId.create(id),AuthorityCeiling.create({
  maxRoleRank:100,maxLevelRank:100,permissionCodes:['orders.read'],
  scopes:[AccessScope.create('TENANT','orders','tenant-1')],...capabilities,
}),new Date());

test('policy activation requires an explicit policy-management capability',()=>{
  const policy=AccessPolicy.create({id:'p1',name:'Policy',priority:1,createdBy:'owner',rules:[{
    permissionCodes:['orders.read'],resource:'orders',effect:'DENY',scopes:[AccessScope.create('TENANT','orders','tenant-1')],
  }]});
  assert.throws(()=>policy.activate(actor('operator')),e=>e.code==='PCC_USERS_POLICY_MANAGEMENT_DENIED');
  assert.doesNotThrow(()=>policy.activate(actor('owner',{mayManageAccessPolicies:true})));
});

test('delegation creation binds grantor identity and explicit delegation capability',()=>{
  const ceiling=AuthorityCeiling.create({maxRoleRank:5,maxLevelRank:5,permissionCodes:['orders.read'],scopes:[AccessScope.create('TENANT','orders','tenant-1')]});
  const input={grantorId:'owner',granteeId:'operator',operations:['orders.read'],targetClasses:['SELLER'],ceiling,scopes:[AccessScope.create('TENANT','orders','tenant-1')],period:AssignmentPeriod.create()};
  assert.throws(()=>DelegationGrant.create(input,actor('attacker',{mayManageDelegations:true})),e=>e.code==='PCC_USERS_INVALID_DELEGATION');
  assert.throws(()=>DelegationGrant.create(input,actor('owner')),e=>e.code==='PCC_USERS_INVALID_DELEGATION');
  assert.doesNotThrow(()=>DelegationGrant.create(input,actor('owner',{mayManageDelegations:true})));
});

test('access change approval requires authority and cannot be self-approved',()=>{
  const req=AccessChangeRequest.create({id:'r1',requesterId:'requester',targetUserId:'target',changeType:'ROLE_ASSIGNMENT',payload:{roleId:'seller'},reason:'Business need',requiredApprovals:1,expiresAt:new Date(Date.now()+60000)});
  assert.throws(()=>req.approve(actor('reviewer'),'Reviewed'),e=>e.code==='PCC_USERS_APPROVAL_AUTHORITY_REQUIRED');
  assert.throws(()=>req.approve(actor('requester',{mayApproveAccessChanges:true}),'Reviewed'),e=>e.code==='PCC_USERS_SELF_APPROVAL');
  assert.doesNotThrow(()=>req.approve(actor('reviewer',{mayApproveAccessChanges:true}),'Reviewed'));
});

test('scheduled assignments become active and then expire using explicit clock values',()=>{
  const now=new Date('2026-01-01T00:00:00.000Z');
  const period=AssignmentPeriod.create(new Date('2026-01-02T00:00:00.000Z'),new Date('2026-01-03T00:00:00.000Z'));
  const scope=AccessScope.create('TENANT','orders','tenant-1');
  const profileModule = await import('../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts');
  const profile=profileModule.UserAccessProfile.create('target');
  const admin=new ActorContext(UserId.create('admin'),AuthorityCeiling.create({maxRoleRank:10,maxLevelRank:10,mayAssignRoles:true}),now);
  const role=profileModule.RoleDefinition.create({id:'role1',key:'seller',name:'Seller',kind:'BUILT_IN',rank:1,createdBy:'system'},{canCreateCustomRoles:false});
  profile.assignRole(role,admin,period);
  assert.equal(profile.getRoleAssignments()[0].status,'SCHEDULED');
  assert.equal(profile.refreshAssignmentLifecycle(new Date('2026-01-02T00:00:00.000Z')),1);
  assert.equal(profile.getRoleAssignments()[0].status,'ACTIVE');
  assert.equal(profile.refreshAssignmentLifecycle(new Date('2026-01-03T00:00:00.000Z')),1);
  assert.equal(profile.getRoleAssignments()[0].status,'EXPIRED');
});

test('group membership requires explicit group-management capability and rejects self changes',()=>{
  const group=UserGroup.create({id:'g1',name:'Operations',createdBy:'owner'});
  assert.throws(()=>group.addMember('seller',actor('operator')),e=>e.code==='PCC_USERS_GROUP_MANAGEMENT_DENIED');
  assert.throws(()=>group.addMember('owner',actor('owner',{mayManageUserGroups:true})),e=>e.code==='PCC_USERS_SELF_ESCALATION');
  group.addMember('seller',actor('owner',{mayManageUserGroups:true}));
  assert.equal(group.getMembers().length,1);
});
