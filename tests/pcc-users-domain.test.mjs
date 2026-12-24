import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccessDecision,
  AccessPolicy,
  AccessScope,
  AccountControlStatus,
  ActorContext,
  AuthorityCeiling,
  AuthorizationEvaluator,
  PermissionEffect,
  PermissionGrant,
  RoleDefinition,
  RoleKind,
  LevelDefinition,
  LevelKind,
  UserAccessProfile,
  UserId,
  PCCUsersDomainException,
  AssignmentPeriod,
  AssignmentStatus,
  PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

const scope = AccessScope.create('TENANT', 'orders', 'tenant-1');
const actor = (id = 'owner-1', overrides = {}) => {
  const scopes=[scope,AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','access-policies'),AccessScope.create('PLATFORM','roles'),AccessScope.create('PLATFORM','levels'),AccessScope.create('PLATFORM','permissions'),AccessScope.create('PLATFORM','user-groups'),AccessScope.create('PLATFORM','delegations')];
  const capabilities={
    mayChangeAccountStatus:true,mayAssignRoles:true,mayAssignLevels:true,mayGrantPermissions:true,mayRevokeAccess:true,
    mayManageRoleDefinitions:true,mayCreateCustomRoles:true,mayCreateCustomLevels:true,mayManageLevelDefinitions:true,
    mayManagePermissionCatalog:true,mayProvisionUserAccessProfile:true,
    ...overrides,
  };
  const permissionGrants=[
    PermissionGrant.create({permissionCode:'orders.read',scope,source:'DIRECT'}),
    PermissionGrant.create({permissionCode:'orders.write',scope,source:'DIRECT'}),
    ...Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP).filter(([key])=>capabilities[key]===true).map(([key,required])=>
      PermissionGrant.create({permissionCode:required.code,scope:scopes.find(item=>item.resource===required.resource)??AccessScope.create('PLATFORM',required.resource),source:'DIRECT'})),
  ];
  return new ActorContext(UserId.create(id),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:100,permissionCodes:['orders.read','orders.write','users.admin.assign'],
    permissionGrants,scopes,...capabilities,
  }),new Date());
};

test('NPCC capability rejects custom Role definitions', () => {
  assert.throws(
    () => RoleDefinition.create({
      id: 'role-custom', key: 'custom_operator', name: 'Custom Operator',
      kind: RoleKind.CUSTOM, rank: 10, createdBy: 'owner-1',
    }, actor('owner-1',{mayCreateCustomRoles:false})),
    (error) => error instanceof PCCUsersDomainException && error.reason === 'CUSTOM_DEFINITION_NOT_SUPPORTED',
  );
});

test('a user cannot assign a Role to their own access profile', () => {
  const profile = UserAccessProfile.create('owner-1',actor('system'), 'ACTIVE');
  const role = RoleDefinition.create({
    id: 'pcc.role.support', key: 'support', name: 'Support',
    kind: RoleKind.BUILT_IN, rank: 0, createdBy: 'system',
  }, actor('system'));
  assert.throws(
    () => profile.assignRole(role, actor('owner-1'), 'Assign support role'),
    (error) => error instanceof PCCUsersDomainException && error.reason === 'SELF_ESCALATION',
  );
});

test('Admin appointment requires its dedicated delegated capability', () => {
  const profile = UserAccessProfile.create('admin-candidate',actor('system'), 'ACTIVE');
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin',
    kind: RoleKind.BUILT_IN, rank: 100, adminRole: true, createdBy: 'system',
  }, actor('system',{mayAppointAdmins:true}));
  assert.throws(
    () => profile.assignRole(adminRole, actor('owner-1', { mayAppointAdmins: false }), 'Appoint administrator'),
    (error) => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_ADMIN_APPOINTMENT_DENIED',
  );
  assert.doesNotThrow(() => profile.assignRole(adminRole, actor('owner-1', { mayAppointAdmins: true }), 'Appoint administrator'));
});

test('Admin Role revocation requires scoped Admin Level authority for every dependent Level', () => {
  const profile = UserAccessProfile.create('admin-candidate', actor('system'), 'ACTIVE');
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin',
    kind: RoleKind.BUILT_IN, rank: 100, adminRole: true, createdBy: 'system',
  }, actor('system', { mayAppointAdmins: true }));
  const adminLevel = LevelDefinition.create({
    id: 'pcc.level.admin.audit', key: 'admin.audit', name: 'Admin Audit',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'admin',
  }, actor('system', { mayManageLevelDefinitions: true }));
  profile.assignRole(adminRole, actor('system', { mayAppointAdmins: true }), 'Appoint administrator');
  profile.assignLevel(adminRole, adminLevel, actor('system', { mayManageAdminLevels: true }), undefined, undefined, 'Assign admin level');

  const targetScope = AccessScope.create('PLATFORM', 'users');
  const revocationActor = new ActorContext(UserId.create('reviewer'), AuthorityCeiling.create({
    maxRoleRank: 100,
    maxLevelRank: 100,
    permissionGrants: [
      PermissionGrant.create({ permissionCode: PCC_USER_CAPABILITY_PERMISSION_MAP.mayRevokeAccess.code, scope: targetScope, source: 'DIRECT' }),
      PermissionGrant.create({ permissionCode: PCC_USER_CAPABILITY_PERMISSION_MAP.mayAppointAdmins.code, scope: targetScope, source: 'DIRECT' }),
    ],
    scopes: [
      targetScope,
      AccessScope.create('PLATFORM', 'roles'),
      AccessScope.create('PLATFORM', 'levels'),
    ],
    mayRevokeAccess: true,
    mayAppointAdmins: true,
    // A boolean alone must not replace the required scoped Permission Grant.
    mayManageAdminLevels: true,
  }), new Date());

  assert.throws(
    () => profile.revokeRole(adminRole, revocationActor, 'Remove administrator'),
    error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED',
  );
});

test('authorization fails closed for a non-active account', () => {
  const evaluator = new AuthorizationEvaluator();
  const result = evaluator.evaluate({
    userId: 'user-1', roleIds: ['seller'], permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope,source:'ROLE'})], permissionCode: 'orders.read', resource: 'orders',
    scope, accountStatus: AccountControlStatus.SUSPENDED,
  }, []);
  assert.equal(result.decision, AccessDecision.DENY);
  assert.equal(result.reason, 'ACCOUNT_NOT_ACTIVE');
});

test('explicit policy deny overrides Role permission grants', () => {
  const policy = AccessPolicy.create({
    id: 'policy-deny-orders', name: 'Deny order reads', priority: 1, createdBy: 'owner-1',
    rules: [{
      subjectRoles: ['seller'], permissionCodes: ['orders.read'], permissionGrants:[{permissionCode:'orders.read',scope}], resource: 'orders',
      effect: PermissionEffect.DENY, scopes: [scope],
    }],
  }, actor('owner-1', { mayManageAccessPolicies: true }));
  policy.activate(actor('owner-1', { mayManageAccessPolicies: true }));
  const result = new AuthorizationEvaluator().evaluate({
    userId: 'seller-1', roleIds: ['seller'], permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope,source:'ROLE'})], permissionCode: 'orders.read', resource: 'orders',
    scope, accountStatus: AccountControlStatus.ACTIVE,
  }, [policy]);
  assert.equal(result.decision, AccessDecision.DENY);
  assert.equal(result.reason, 'EXPLICIT_POLICY_DENY');
});

test('direct permission grant is limited by the assigned scope', () => {
  const evaluator = new AuthorizationEvaluator();
  const result = evaluator.evaluate({
    userId: 'seller-1', roleIds: ['seller'], permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope,source:'DIRECT'})],
    permissionCode: 'orders.read', resource: 'orders',
    scope: AccessScope.create('TENANT', 'orders', 'tenant-2'),
    accountStatus: AccountControlStatus.ACTIVE,
  }, []);
  assert.equal(result.decision, AccessDecision.DENY);
});

import {
  AggregateRoot as SharedAggregateRoot,
  DomainEvent as SharedDomainEvent,
} from '../src/Shared/Domain/DomainCore.ts';
import { FixedClock } from '../src/Shared/Time/Clock.ts';

test('shared domain primitives are importable outside PCCUsers and preserve event versions', () => {
  class TestEvent extends SharedDomainEvent {
    eventName = 'test.created';
    eventVersion = 1;
    constructor(aggregateId, version) {
      super(aggregateId, version, { actorId: 'test-actor' });
    }
  }
  class TestAggregate extends SharedAggregateRoot {
    constructor() { super(); }
    create() { return this.recordEvent((version) => new TestEvent('aggregate-1', version)); }
  }

  const aggregate = new TestAggregate();
  aggregate.create();
  assert.equal(aggregate.version, 1);
  assert.equal(aggregate.peekDomainEvents().length, 1);
  assert.equal(aggregate.pullDomainEvents().length, 1);
  assert.equal(aggregate.peekDomainEvents().length, 0);
});

test('shared FixedClock returns defensive timestamps and advances deterministically', () => {
  const clock = new FixedClock(1_000);
  const first = clock.now();
  first.setTime(9_999);
  assert.equal(clock.now().getTime(), 1_000);
  clock.advance(250);
  assert.equal(clock.now().getTime(), 1_250);
});


test('assignment lifecycle is deterministic with an injected fixed timestamp', () => {
  const clock = new FixedClock(1_000);
  const profile = UserAccessProfile.create('user-target', actor('system'), 'ACTIVE');
  const role = RoleDefinition.create({
    id: 'role-clock-test', key: 'clock_test', name: 'Clock Test',
    kind: RoleKind.BUILT_IN, rank: 1, createdBy: 'system',
  }, actor('system'));
  const future = AssignmentPeriod.create(new Date(2_000));
  profile.assignRole(role, actor('owner-1'), 'Schedule role assignment', future, clock.now());
  assert.equal(profile.toSnapshot().roles[0].status, AssignmentStatus.SCHEDULED);
  clock.advance(1_000);
  assert.equal(profile.refreshAssignmentLifecycle(clock.now()), 1);
  assert.equal(profile.toSnapshot().roles[0].status, AssignmentStatus.ACTIVE);
});


test('access profile provisioning requires an explicit initial account-control status', () => {
  const profile = UserAccessProfile.create('pending-user', actor('system'), AccountControlStatus.DISABLED);
  assert.equal(profile.getStatus(), AccountControlStatus.DISABLED);
  assert.throws(
    () => UserAccessProfile.create('implicit-status-user', actor('system')),
    error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_INVALID_INITIAL_STATUS',
  );
});


test('AccessPolicy keeps explicit permission/scope pairs instead of widening their Cartesian product',()=>{
  const evaluator=new AuthorizationEvaluator();
  const otherScope=AccessScope.create('TENANT','orders','tenant-2');
  const policy=AccessPolicy.create({
    id:'policy-scoped-pairs',name:'Scoped pair policy',priority:10,createdBy:'owner-1',
    rules:[{subjectRoles:['seller'],permissionCodes:['orders.read'],permissionGrants:[{permissionCode:'orders.read',scope}],resource:'orders',effect:PermissionEffect.ALLOW,scopes:[scope,otherScope]}],
  },actor('owner-1',{mayManageAccessPolicies:true}));
  policy.activate(actor('owner-1',{mayManageAccessPolicies:true}));
  const context={userId:'seller-1',roleIds:['seller'],permissionGrants:[],permissionCode:'orders.read',resource:'orders',scope:otherScope,accountStatus:AccountControlStatus.ACTIVE};
  assert.equal(evaluator.evaluate(context,[policy]).decision,AccessDecision.DENY);
  assert.equal(evaluator.evaluate({...context,scope},[policy]).decision,AccessDecision.ALLOW);
});
