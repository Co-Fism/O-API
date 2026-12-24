import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AccessChangeRequest, AccessPolicy, AccessPolicyStatus, AccessScope, ActorContext, AssignmentPeriod,
  AccessDecision, AuthorityCeiling, DelegationGrant, UserGroup, UserId, UserAccessProfile, RoleDefinition, PermissionDefinition, PermissionRisk, PermissionCode, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { AuthorizationEvaluator } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/Services/PCCUsers.domain-services.ts';

const actor=(id,overrides={})=>{
  const scopes=[AccessScope.create('TENANT','orders','tenant-1'),AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','access-policies'),AccessScope.create('PLATFORM','user-groups'),AccessScope.create('PLATFORM','roles'),AccessScope.create('PLATFORM','levels'),AccessScope.create('PLATFORM','permissions'),AccessScope.create('PLATFORM','delegations')];
  const capabilities={mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayCreateCustomRoles:true,mayCreateCustomLevels:true,mayManagePermissionCatalog:true,mayProvisionUserAccessProfile:true,...overrides};
  const permissionGrants=[
    PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1'),source:'DIRECT'}),
    ...Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP).filter(([key])=>capabilities[key]===true).map(([key,required])=>PermissionGrant.create({
      permissionCode:required.code,scope:scopes.find(scope=>scope.resource===required.resource)??AccessScope.create('PLATFORM',required.resource),source:'DIRECT',
    })),
  ];
  return new ActorContext(UserId.create(id),AuthorityCeiling.create({maxRoleRank:100,maxLevelRank:100,permissionCodes:['orders.read'],permissionGrants,scopes,...capabilities}),new Date());
};

test('policy activation requires an explicit policy-management capability',()=>{
  const policy=AccessPolicy.create({id:'p1',name:'Policy',priority:1,createdBy:'owner',rules:[{
    permissionCodes:['orders.read'],permissionGrants:[{permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1')}],resource:'orders',effect:'DENY',scopes:[AccessScope.create('TENANT','orders','tenant-1')],
  }]},actor('owner',{mayManageAccessPolicies:true}));
  assert.throws(()=>policy.activate(actor('operator')),e=>e.code==='PCC_USERS_POLICY_MANAGEMENT_DENIED');
  assert.doesNotThrow(()=>policy.activate(actor('owner',{mayManageAccessPolicies:true})));
});

test('delegation creation binds grantor identity and explicit delegation capability',()=>{
  const ceiling=AuthorityCeiling.create({maxRoleRank:5,maxLevelRank:5,permissionCodes:['orders.read'],permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1'),source:'DIRECT'})],scopes:[AccessScope.create('TENANT','orders','tenant-1')]});
  const input={grantorId:'owner',granteeId:'operator',operations:['orders.read'],targetClasses:['SELLER'],ceiling,scopes:[AccessScope.create('TENANT','orders','tenant-1')],period:AssignmentPeriod.create()};
  assert.throws(()=>DelegationGrant.create(input,actor('attacker',{mayManageDelegations:true})),e=>e.code==='PCC_USERS_INVALID_DELEGATION');
  assert.throws(()=>DelegationGrant.create(input,actor('owner')),e=>e.code==='PCC_USERS_INVALID_DELEGATION');
  assert.doesNotThrow(()=>DelegationGrant.create(input,actor('owner',{mayManageDelegations:true})));
});

test('access change approval requires authority and cannot be self-approved',()=>{
  const req=AccessChangeRequest.create({id:'r1',requesterId:'requester',targetUserId:'target',changeType:'ROLE_ASSIGNMENT',payload:{roleId:'seller'},reason:'Business need',requiredApprovals:1,expiresAt:new Date(Date.now()+60000)},actor('requester'));
  assert.throws(()=>req.approve(actor('reviewer'),'Reviewed'),e=>e.code==='PCC_USERS_APPROVAL_AUTHORITY_REQUIRED');
  assert.throws(()=>req.approve(actor('requester',{mayApproveAccessChanges:true}),'Reviewed'),e=>e.code==='PCC_USERS_SELF_APPROVAL');
  assert.doesNotThrow(()=>req.approve(actor('reviewer',{mayApproveAccessChanges:true}),'Reviewed'));
});

test('scheduled assignments become active and then expire using explicit clock values',()=>{
  const start=new Date(Date.now()+60_000);
  const end=new Date(start.getTime()+60_000);
  const period=AssignmentPeriod.create(start,end);
  const profile=UserAccessProfile.create('target',actor('system'), 'ACTIVE');
  const admin=new ActorContext(UserId.create('admin'),AuthorityCeiling.create({maxRoleRank:10,maxLevelRank:10,mayAssignRoles:true,permissionGrants:[
    PermissionGrant.create({permissionCode:'orders.read',scope:AccessScope.create('TENANT','orders','tenant-1'),source:'DIRECT'}),
    PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayAssignRoles.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'}),
  ],scopes:[AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','roles'),AccessScope.create('TENANT','orders','tenant-1')]}),new Date());
  const role=RoleDefinition.create({id:'pcc.role.support',key:'support',name:'Support',kind:'BUILT_IN',rank:0,createdBy:'system'},actor('system'));
  profile.assignRole(role,admin,'Assign support role',period);
  assert.equal(profile.getRoleAssignments()[0].status,'SCHEDULED');
  assert.equal(profile.refreshAssignmentLifecycle(start),1);
  assert.equal(profile.getRoleAssignments()[0].status,'ACTIVE');
  assert.equal(profile.refreshAssignmentLifecycle(end),1);
  assert.equal(profile.getRoleAssignments()[0].status,'EXPIRED');
});

test('group membership requires explicit group-management capability and rejects self changes',()=>{
  const group=UserGroup.create({id:'g1',name:'Operations',createdBy:'owner'},actor('owner',{mayManageUserGroups:true}));
  assert.throws(()=>group.addMember('seller',actor('operator')),e=>e.code==='PCC_USERS_GROUP_MANAGEMENT_DENIED');
  assert.throws(()=>group.addMember('owner',actor('owner',{mayManageUserGroups:true})),e=>e.code==='PCC_USERS_SELF_ESCALATION');
  group.addMember('seller',actor('owner',{mayManageUserGroups:true}));
  assert.equal(group.getMembers().length,1);
});

test('permission catalog lifecycle requires explicit authority and bounded scope',()=>{
  const definition=PermissionDefinition.create({code:'orders.export',resource:'orders',action:'export',risk:PermissionRisk.HIGH,delegable:true},actor('catalog-admin',{mayManagePermissionCatalog:true}));
  assert.throws(()=>definition.deactivate(actor('operator',{mayManagePermissionCatalog:false})),e=>e.code==='PCC_USERS_PERMISSION_CATALOG_MANAGEMENT_DENIED');
  assert.doesNotThrow(()=>definition.deactivate(actor('catalog-admin',{mayManagePermissionCatalog:true})));
  assert.equal(definition.isActive(),false);
});

test('system-owned permission catalog entries cannot be deactivated even by catalog managers',()=>{
  const definition=PermissionDefinition.create({code:'system.root',resource:'platform',action:'root',risk:PermissionRisk.CRITICAL,delegable:false,systemOwned:true},actor('catalog-admin',{mayManagePermissionCatalog:true,mayManageSystemPermissions:true}));
  assert.throws(()=>definition.deactivate(actor('catalog-admin',{mayManagePermissionCatalog:true})),e=>e.code==='PCC_USERS_SYSTEM_PERMISSION');
});

test('user access profile snapshot restores assignment periods and scopes defensively',async()=>{
  const profile=UserAccessProfile.create('snapshot-user',actor('system'), 'ACTIVE');
  const start=new Date(Date.now()-1000);
  const period=AssignmentPeriod.create(start);
  const targetScope=AccessScope.create('TENANT','orders','tenant-1');
  const admin=actor('snapshot-admin',{mayGrantPermissions:true});
  profile.grantPermission(PermissionCode.create('orders.read'),targetScope,admin,period);
  const restored=UserAccessProfile.restore(profile.toSnapshot());
  assert.equal(restored.getPermissionAssignments()[0].scope.equals(targetScope),true);
  assert.equal(restored.getPermissionAssignments()[0].period.isActive(),true);
});

test('aggregate factories reject actor spoofing and missing creation authority',()=>{
  assert.throws(()=>RoleDefinition.create({id:'spoofed-role',key:'spoofed.role',name:'Spoofed',kind:'BUILT_IN',rank:1,createdBy:'victim'},actor('attacker')),e=>e.code==='PCC_USERS_ROLE_DEFINITION_MANAGEMENT_DENIED');
  assert.throws(()=>AccessPolicy.create({id:'spoofed-policy',name:'Spoofed',priority:1,createdBy:'victim',rules:[{permissionCodes:['orders.read'],resource:'orders',effect:'DENY',scopes:[AccessScope.create('TENANT','orders','tenant-1')]}]},actor('attacker',{mayManageAccessPolicies:true})),e=>e.code==='PCC_USERS_POLICY_MANAGEMENT_DENIED');
  assert.throws(()=>AccessChangeRequest.create({id:'spoofed-request',requesterId:'victim',targetUserId:'target',changeType:'ROLE_ASSIGNMENT',payload:{roleId:'seller'},reason:'Business need',requiredApprovals:1,expiresAt:new Date(Date.now()+60000)},actor('attacker')));
  assert.throws(()=>UserGroup.create({id:'unauthorized-group',name:'Unauthorized',createdBy:'operator'},actor('operator')));
  assert.throws(()=>PermissionDefinition.create({code:'orders.unsafe',resource:'orders',action:'unsafe',risk:PermissionRisk.HIGH,delegable:true},actor('operator',{mayManagePermissionCatalog:false})));
});

test('one reviewer cannot submit multiple decisions on the same access change',()=>{
  const request=AccessChangeRequest.create({id:'single-reviewer',requesterId:'requester',targetUserId:'target',changeType:'ROLE_ASSIGNMENT',payload:{roleId:'seller'},reason:'Business need',requiredApprovals:2,expiresAt:new Date(Date.now()+60000)},actor('requester'));
  const reviewer=actor('reviewer',{mayApproveAccessChanges:true});
  request.approve(reviewer,'First review');
  assert.throws(()=>request.reject(reviewer,'Changing my vote'),e=>e.code==='PCC_USERS_REJECTION_DENIED');
  assert.equal(request.getStatus(),'PENDING');
});

test('access profile provisioning requires its dedicated system capability',()=>{
  assert.throws(()=>UserAccessProfile.create('unprovisioned-user',actor('operator',{mayProvisionUserAccessProfile:false}), 'ACTIVE'),e=>e.code==='PCC_USERS_PROFILE_PROVISIONING_DENIED');
  assert.doesNotThrow(()=>UserAccessProfile.create('provisioned-user',actor('provisioner',{mayProvisionUserAccessProfile:true}), 'ACTIVE'));
});


test('authority never combines an unrelated permission and scope into a new grant',()=>{
  const tenantScope=AccessScope.create('TENANT','orders','tenant-1');
  const otherScope=AccessScope.create('TENANT','orders','tenant-2');
  const ceiling=AuthorityCeiling.create({maxRoleRank:1,maxLevelRank:1,permissionGrants:[
    PermissionGrant.create({permissionCode:'orders.read',scope:tenantScope,source:'DIRECT'}),
    PermissionGrant.create({permissionCode:'orders.write',scope:otherScope,source:'DIRECT'}),
  ]});
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.read')),false);
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.read'),tenantScope),true);
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.read'),otherScope),false);
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.write'),tenantScope),false);
  const restored=AuthorityCeiling.restore(ceiling.toSnapshot());
  assert.equal(restored.canGrant(PermissionCode.create('orders.read'),tenantScope),true);
  assert.equal(restored.canGrant(PermissionCode.create('orders.read'),otherScope),false);
  const legacySnapshot=ceiling.toSnapshot();
  delete legacySnapshot.permissionGrants;
  const legacy=AuthorityCeiling.restore(legacySnapshot);
  assert.equal(legacy.canGrant(PermissionCode.create('orders.read'),tenantScope),false);
  const mismatchedCeiling=AuthorityCeiling.create({maxRoleRank:1,maxLevelRank:1,permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope:otherScope,source:'DIRECT'})]});
  assert.equal(ceiling.dominates(mismatchedCeiling),false);
});


test('authorization evaluator applies the same permission/scope rule to Role and Direct grants',()=>{
  const evaluator=new AuthorizationEvaluator();
  const allowedScope=AccessScope.create('TENANT','orders','tenant-1');
  const deniedScope=AccessScope.create('TENANT','orders','tenant-2');
  const grant=PermissionGrant.create({permissionCode:'orders.read',scope:allowedScope,source:'ROLE'});
  const context={userId:'user-1',roleIds:['role-1'],permissionGrants:[grant],permissionCode:'orders.read',resource:'orders',scope:allowedScope,accountStatus:'ACTIVE'};
  assert.equal(evaluator.evaluate(context,[]).decision,AccessDecision.ALLOW);
  assert.equal(evaluator.evaluate({...context,scope:deniedScope},[]).decision,AccessDecision.DENY);
  assert.equal(evaluator.evaluate({...context,permissionGrants:[],rolePermissionCodes:['orders.read']},[]).decision,AccessDecision.DENY);
  assert.equal(evaluator.evaluate({...context,resource:'users'},[]).decision,AccessDecision.DENY);
});


test('expired Permission Grants cannot authorize even when the code and Scope match',()=>{
  const scope=AccessScope.create('TENANT','orders','tenant-1');
  const now=Date.now();
  const expired=PermissionGrant.create({permissionCode:'orders.read',scope,source:'DIRECT',validity:AssignmentPeriod.create(new Date(now-10_000),new Date(now-1_000))});
  const ceiling=AuthorityCeiling.create({maxRoleRank:1,maxLevelRank:1,permissionGrants:[expired]});
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.read'),scope),false);
});


test('legacy policies remain readable but detached permission/scope lists never authorize',()=>{
  const legacy=AccessPolicy.restore({
    id:'legacy-policy',name:'Legacy policy',priority:1,
    rules:[{permissionCodes:['orders.read'],resource:'orders',effect:'ALLOW',scopes:[AccessScope.create('TENANT','orders','tenant-1')]}],
    status:AccessPolicyStatus.ACTIVE,createdBy:'owner',version:1,
  });
  const rule=legacy.getRules()[0];
  assert.deepEqual(rule.permissionCodes,['orders.read']);
  assert.equal(rule.scopes.length,1);
  assert.deepEqual(rule.permissionGrants,[]);
  const result=new AuthorizationEvaluator().evaluate({
    userId:'seller-1',roleIds:['seller'],permissionGrants:[],permissionCode:'orders.read',
    resource:'orders',scope:AccessScope.create('TENANT','orders','tenant-1'),accountStatus:'ACTIVE',
  },[legacy]);
  assert.equal(result.decision,'DENY');
  const snapshot=legacy.toSnapshot();
  assert.deepEqual(snapshot.rules[0].permissionCodes,['orders.read']);
});

test('new policies reject detached permission and scope arrays without explicit grants',()=>{
  assert.throws(()=>AccessPolicy.create({
    id:'unscoped-policy',name:'Unscoped policy',priority:1,createdBy:'owner',
    rules:[{permissionCodes:['orders.read'],resource:'orders',effect:'ALLOW',scopes:[AccessScope.create('TENANT','orders','tenant-1')]}],
  },actor('owner',{mayManageAccessPolicies:true})),e=>e.code==='PCC_USERS_INVALID_POLICY_RULE');
});
