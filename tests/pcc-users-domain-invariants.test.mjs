import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccessScope,
  AssignmentPeriod,
  AuthorityCeiling,
  UserId,
  ActorContext,
  PermissionCode,
  PermissionGrant,
  PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

test('resource-bound PLATFORM scope does not widen to another resource family', () => {
  const ordersPlatformScope = AccessScope.create('PLATFORM', 'orders');
  const tenantOrders = AccessScope.create('TENANT', 'orders', 'tenant-1');
  const tenantCustomers = AccessScope.create('TENANT', 'customers', 'tenant-1');

  assert.equal(ordersPlatformScope.contains(tenantOrders), true);
  assert.equal(ordersPlatformScope.contains(tenantCustomers), false);
});

test('global PLATFORM scope contains bounded scopes', () => {
  const global = AccessScope.create('PLATFORM', '*');
  assert.equal(global.contains(AccessScope.create('TENANT', 'orders', 'tenant-1')), true);
  assert.equal(global.contains(AccessScope.create('RESOURCE', 'orders', 'order-1')), true);
});

test('non-platform scopes cannot widen across scope types or tenant identifiers', () => {
  const tenantOne = AccessScope.create('TENANT', '*', 'tenant-1');
  assert.equal(tenantOne.contains(AccessScope.create('TENANT', 'orders', 'tenant-1')), true);
  assert.equal(tenantOne.contains(AccessScope.create('TENANT', 'orders', 'tenant-2')), false);
  assert.equal(tenantOne.contains(AccessScope.create('RESOURCE', 'orders', 'order-1')), false);
});

test('unknown access scope types are rejected at runtime', () => {
  assert.throws(() => AccessScope.create('UNRECOGNIZED', 'orders'), (error) => error?.code === 'PCC_USERS_INVALID_SCOPE');
});

test('tenant and resource scopes require an identifier', () => {
  assert.throws(() => AccessScope.create('TENANT', 'orders'));
  assert.throws(() => AccessScope.create('RESOURCE', 'orders'));
});

test('AssignmentPeriod does not expose mutable internal Date instances', () => {
  const start = new Date('2026-01-01T00:00:00.000Z');
  const end = new Date('2026-02-01T00:00:00.000Z');
  const period = AssignmentPeriod.create(start, end);

  start.setUTCFullYear(2030);
  end.setUTCFullYear(2031);
  const exposedStart = period.startsAt;
  exposedStart.setUTCFullYear(2040);

  assert.equal(period.startsAt.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(period.endsAt?.toISOString(), '2026-02-01T00:00:00.000Z');
});

test('AuthorityCeiling defensively freezes permission and scope collections', () => {
  const ceiling = AuthorityCeiling.create({
    maxRoleRank: 10,
    maxLevelRank: 10,
    permissionCodes: ['orders.read'],
    scopes: [AccessScope.create('TENANT', 'orders', 'tenant-1')],
  });

  assert.equal(Object.isFrozen(ceiling.permissionCodes), true);
  assert.equal(Object.isFrozen(ceiling.scopes), true);
});

test('ordinary Permission grants never become Scope Management Authority',()=>{
  const scope=AccessScope.create('TENANT','orders','tenant-1');
  const ceiling=AuthorityCeiling.create({
    maxRoleRank:1,maxLevelRank:1,
    permissionGrants:[PermissionGrant.create({permissionCode:'orders.read',scope,source:'DIRECT'})],
  });
  assert.equal(ceiling.canGrant(PermissionCode.create('orders.read'),scope),true);
  assert.equal(ceiling.canManage(scope),false);
  const explicitlyManaged=AuthorityCeiling.create({maxRoleRank:1,maxLevelRank:1,scopes:[scope]});
  assert.equal(explicitlyManaged.canManage(scope),true);
  assert.equal(explicitlyManaged.canGrant(PermissionCode.create('orders.read'),scope),false);
});

test('ActorContext returns a defensive copy of its authentication timestamp', () => {
  const authenticatedAt = new Date('2026-01-01T00:00:00.000Z');
  const context = new ActorContext(
    UserId.create('admin-1'),
    AuthorityCeiling.create({ maxRoleRank: 10, maxLevelRank: 10 }),
    authenticatedAt,
  );

  authenticatedAt.setUTCFullYear(2040);
  const exposed = context.authenticatedAt;
  exposed.setUTCFullYear(2050);

  assert.equal(context.authenticatedAt.toISOString(), '2026-01-01T00:00:00.000Z');
});

import {
  LevelDefinition,
  LevelKind,
  RoleDefinition,
  RoleKind,
  AccessChangeRequest,
  UserAccessProfile,
  NPCC_STANDARD_ROLES,
  NPCC_STANDARD_LEVELS,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';

const actor = (id = 'owner-1', overrides = {}) => {
  const scopes=overrides.scopes??[AccessScope.create('PLATFORM','users'),AccessScope.create('PLATFORM','roles'),AccessScope.create('PLATFORM','levels'),AccessScope.create('PLATFORM','permissions')];
  const capabilities={
    mayChangeAccountStatus:true,mayAssignRoles:true,mayAssignLevels:true,mayGrantPermissions:true,mayRevokeAccess:true,
    mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayCreateCustomRoles:true,mayCreateCustomLevels:true,
    mayManagePermissionCatalog:true,mayProvisionUserAccessProfile:true,mayApproveAccessChanges:true,
    ...overrides,
  };
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,required])=>PermissionGrant.create({
      permissionCode:required.code,
      scope:scopes.find(scope=>scope.resource===required.resource)??AccessScope.create('PLATFORM',required.resource),
      source:'DIRECT',
    }));
  return new ActorContext(UserId.create(id),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:100,permissionGrants,scopes,...capabilities,
  }),new Date());
};

test('Role definition mutations advance aggregate version and emit domain events', () => {
  const role = RoleDefinition.create({
    id: 'custom-role-1',
    key: 'custom.operator',
    name: 'Operator',
    kind: RoleKind.CUSTOM,
    rank: 10,
    createdBy: 'owner-1',
  }, actor('owner-1'));

  role.pullDomainEvents();
  role.rename('Operations Operator', actor('owner-1'));

  assert.equal(role.version, 2);
  const events = role.pullDomainEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventName, 'pcc.users.role-definition-changed');
});

test('Level rank changes advance aggregate version and emit domain events', () => {
  const level = LevelDefinition.create({
    id: 'custom-level-1',
    key: 'custom.level',
    name: 'Custom Level',
    kind: LevelKind.CUSTOM,
    rank: 10,
    roleKey: 'custom.operator',
  }, actor('owner-1'));

  level.pullDomainEvents();
  level.changeRank(20, actor('owner-1'));

  assert.equal(level.version, 2);
  const events = level.pullDomainEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventName, 'pcc.users.level-definition-changed');
});

test('each access-change approval is recorded, not only the final approval', () => {
  const request = AccessChangeRequest.create({
    id: 'request-1',
    requesterId: 'requester-1',
    targetUserId: 'target-1',
    changeType: 'ROLE_ASSIGNMENT',
    payload: { roleId: 'support' },
    reason: 'Operational coverage',
    requiredApprovals: 2,
    expiresAt: new Date(Date.now() + 60_000),
  }, actor('requester-1'));
  request.pullDomainEvents();

  request.approve(actor('approver-1', { mayApproveAccessChanges: true }), 'Reviewed');
  assert.equal(request.getStatus(), 'PENDING');
  assert.equal(request.version, 2);

  request.approve(actor('approver-2', { mayApproveAccessChanges: true }), 'Second review');
  assert.equal(request.getStatus(), 'APPROVED');
  assert.equal(request.version, 5);

  const events = request.pullDomainEvents();
  assert.equal(events.length, 4);
  assert.equal(events[0].eventName, 'pcc.users.access-change-decision-recorded');
  assert.equal(events[1].eventName, 'pcc.users.access-change-decision-recorded');
  assert.equal(events[2].eventName, 'pcc.users.access-change-approved');
  assert.equal(events[3].eventName, 'pcc.users.access-change-status-changed');
});

test('access-change rejection is recorded as a domain event and state transition', () => {
  const request = AccessChangeRequest.create({
    id: 'request-2',
    requesterId: 'requester-1',
    targetUserId: 'target-1',
    changeType: 'PERMISSION_GRANT',
    payload: { permission: 'orders.read' },
    reason: 'Temporary support access',
    requiredApprovals: 1,
    expiresAt: new Date(Date.now() + 60_000),
  }, actor('requester-1'));
  request.pullDomainEvents();

  request.reject(actor('approver-1', { mayApproveAccessChanges: true }), 'Insufficient justification');

  assert.equal(request.getStatus(), 'REJECTED');
  assert.equal(request.version, 3);
  assert.deepEqual(
    request.pullDomainEvents().map((event) => event.eventName),
    [
      'pcc.users.access-change-decision-recorded',
      'pcc.users.access-change-status-changed',
    ],
  );
});

test('request expiry is an explicit, versioned domain transition', () => {
  const expiresAt = new Date(Date.now() + 60_000);
  const request = AccessChangeRequest.create({
    id: 'request-expiry',
    requesterId: 'requester-1',
    targetUserId: 'target-1',
    changeType: 'ROLE_ASSIGNMENT',
    payload: { roleId: 'support' },
    reason: 'Temporary operational coverage',
    requiredApprovals: 1,
    expiresAt,
  }, actor('requester-1'));
  request.pullDomainEvents();

  request.expire(new Date(expiresAt.getTime() + 1), 'system:expiry-worker');

  assert.equal(request.getStatus(), 'EXPIRED');
  assert.equal(request.version, 2);
  const events = request.pullDomainEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].eventName, 'pcc.users.access-change-status-changed');
});

test('inactive Role definitions cannot be assigned', () => {
  const profile = UserAccessProfile.create('target-user',actor('system'), 'ACTIVE');
  const role = RoleDefinition.create({
    id: 'inactive-role',
    key: 'inactive.role',
    name: 'Inactive Role',
    kind: RoleKind.CUSTOM,
    rank: 5,
    createdBy: 'owner-1',
  }, actor('owner-1'));
  role.deactivate(actor('owner-1'));

  assert.throws(
    () => profile.assignRole(role, actor('owner-1'), 'Assign role'),
    (error) => error?.code === 'PCC_USERS_ROLE_INACTIVE',
  );
});

test('inactive Level definitions cannot be assigned', () => {
  const profile = UserAccessProfile.create('target-user',actor('system'), 'ACTIVE');
  const authority = actor('owner-1');
  const role = RoleDefinition.create({
    id: 'active-role',
    key: 'active.role',
    name: 'Active Role',
    kind: RoleKind.CUSTOM,
    rank: 5,
    createdBy: 'owner-1',
  }, actor('owner-1'));
  const level = LevelDefinition.create({
    id: 'inactive-level',
    key: 'inactive.level',
    name: 'Inactive Level',
    kind: LevelKind.CUSTOM,
    rank: 5,
    roleKey: 'active.role',
  }, actor('owner-1'));
  profile.assignRole(role, authority, 'Assign role');
  level.deactivate(actor('owner-1'));

  assert.throws(
    () => profile.assignLevel(role, level, authority),
    (error) => error?.code === 'PCC_USERS_INACTIVE_DEFINITION',
  );
});

test('a high rank ceiling alone does not authorize Role assignment', () => {
  const profile = UserAccessProfile.create('target-user',actor('system'), 'ACTIVE');
  const role = RoleDefinition.create({
    id: 'role-within-rank',
    key: 'rank.allowed',
    name: 'Rank Allowed',
    kind: RoleKind.CUSTOM,
    rank: 5,
    createdBy: 'owner-1',
  }, actor('owner-1'));
  const actorWithoutAssignmentCapability = new ActorContext(
    UserId.create('operator-1'),
    AuthorityCeiling.create({ maxRoleRank: 100, maxLevelRank: 100, scopes:[AccessScope.create('PLATFORM','users')] }),
    new Date(),
  );

  assert.throws(
    () => profile.assignRole(role, actorWithoutAssignmentCapability, 'Attempt role assignment'),
    (error) => error?.code === 'PCC_USERS_ROLE_ASSIGNMENT_DENIED',
  );
});

test('Role definition mutation requires its dedicated authority capability', () => {
  const role = RoleDefinition.create({
    id: 'role-definition-1',
    key: 'role.definition',
    name: 'Role Definition',
    kind: RoleKind.CUSTOM,
    rank: 5,
    createdBy: 'owner-1',
  }, actor('owner-1'));
  const actorWithoutDefinitionCapability = new ActorContext(
    UserId.create('operator-1'),
    AuthorityCeiling.create({ maxRoleRank: 100, maxLevelRank: 100 }),
    new Date(),
  );

  assert.throws(
    () => role.rename('Changed Name', actorWithoutDefinitionCapability),
    (error) => error?.code === 'PCC_USERS_ROLE_DEFINITION_MANAGEMENT_DENIED',
  );
});


test('Role definition creation cannot exceed the actor role-rank ceiling', () => {
  assert.throws(
    () => RoleDefinition.create({
      id: 'over-ceiling-role',
      key: 'over.ceiling.role',
      name: 'Over Ceiling Role',
      kind: RoleKind.CUSTOM,
      rank: 101,
      createdBy: 'owner-1',
    }, actor('owner-1')),
    (error) => error?.code === 'PCC_USERS_ROLE_CEILING',
  );
});

test('Level definition creation cannot exceed the actor level-rank ceiling', () => {
  assert.throws(
    () => LevelDefinition.create({
      id: 'over-ceiling-level',
      key: 'over.ceiling.level',
      name: 'Over Ceiling Level',
      kind: LevelKind.CUSTOM,
      rank: 101,
    }, actor('owner-1')),
    (error) => error?.code === 'PCC_USERS_LEVEL_CEILING',
  );
});

test('permission revocation requires authority over the target user as well as the permission scope', () => {
  const profile = UserAccessProfile.create('target-user', actor('system'), 'ACTIVE');
  const permissionScope = AccessScope.create('TENANT', 'orders', 'tenant-1');
  const permissionCode = PermissionCode.create('orders.read');
  const grantor = new ActorContext(
    UserId.create('grantor-1'),
    AuthorityCeiling.create({
      maxRoleRank: 100,
      maxLevelRank: 100,
      permissionCodes: ['orders.read'],
      permissionGrants:[
        PermissionGrant.create({permissionCode:'orders.read',scope:permissionScope,source:'DIRECT'}),
        PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayGrantPermissions.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'}),
        PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayRevokeAccess.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'}),
      ],
      scopes: [
        AccessScope.create('PLATFORM', 'users'),
        AccessScope.create('PLATFORM', 'permissions'),
        permissionScope,
      ],
      mayGrantPermissions: true,
      mayRevokeAccess: true,
    }),
    new Date(),
  );
  profile.grantPermission(permissionCode, permissionScope, grantor);

  const permissionScopeOnly = new ActorContext(
    UserId.create('operator-1'),
    AuthorityCeiling.create({
      maxRoleRank: 10,
      maxLevelRank: 10,
      permissionGrants:[PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayRevokeAccess.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'})],
      scopes: [permissionScope],
      mayRevokeAccess: true,
    }),
    new Date(),
  );
  assert.throws(
    () => profile.revokePermission(permissionCode, permissionScope, permissionScopeOnly),
    (error) => error?.code === 'PCC_USERS_TARGET_SCOPE_DENIED',
  );
  assert.equal(profile.getPermissionAssignments()[0].status, 'ACTIVE');

  const targetAndAssignmentScopeRevoker = new ActorContext(
    UserId.create('operator-2'),
    AuthorityCeiling.create({
      maxRoleRank: 10,
      maxLevelRank: 10,
      permissionGrants:[PermissionGrant.create({permissionCode:PCC_USER_CAPABILITY_PERMISSION_MAP.mayRevokeAccess.code,scope:AccessScope.create('PLATFORM','users'),source:'DIRECT'})],
      scopes: [AccessScope.create('PLATFORM', 'users'), permissionScope],
      mayRevokeAccess: true,
    }),
    new Date(),
  );
  assert.throws(
    () => profile.revokePermission(permissionCode, permissionScope, targetAndAssignmentScopeRevoker),
    (error) => error?.code === 'PCC_USERS_ACCESS_REVOCATION_DENIED',
  );
  assert.equal(profile.getPermissionAssignments()[0].status, 'ACTIVE');
});

test('Level assignment period must be fully contained in its Role assignment period', () => {
  const profile = UserAccessProfile.create('target-user', actor('system'), 'ACTIVE');
  const authority = actor('owner-1');
  const role = RoleDefinition.create({
    id: 'period-role', key: 'period.role', name: 'Period Role',
    kind: RoleKind.CUSTOM, rank: 5, createdBy: 'owner-1',
  }, authority);
  const level = LevelDefinition.create({
    id: 'period-level', key: 'period.level', name: 'Period Level',
    kind: LevelKind.CUSTOM, rank: 5, roleKey: 'period.role',
  }, authority);
  profile.assignRole(role, authority, 'Assign role for bounded period', AssignmentPeriod.create(
    new Date('2027-01-01T00:00:00.000Z'), new Date('2027-02-01T00:00:00.000Z'),
  ));

  assert.throws(
    () => profile.assignLevel(role, level, authority, AssignmentPeriod.create(
      new Date('2027-01-15T00:00:00.000Z'), new Date('2027-02-15T00:00:00.000Z'),
    )),
    (error) => error?.code === 'PCC_USERS_LEVEL_REQUIRES_ROLE',
  );
  assert.equal(profile.getLevelAssignments().length, 0);
});


test('NPCC standard catalog preserves legacy role and level keys without cross-domain authority ranks', () => {
  assert.deepEqual(NPCC_STANDARD_ROLES.map((role) => role.legacyRole), [
    'USER', 'CUSTOMER', 'SELLER', 'ADMIN', 'SUPPORT', 'BOT', 'DEVELOPER',
  ]);
  assert.equal(Object.isFrozen(NPCC_STANDARD_ROLES[0]), true);
  assert.equal(NPCC_STANDARD_ROLES.find((role) => role.key === 'bot').assignable, false);
  assert.equal(NPCC_STANDARD_ROLES.find((role) => role.key === 'developer').assignable, false);
  assert.ok(NPCC_STANDARD_LEVELS.filter((level) => level.roleKey === 'customer').every((level) => level.authorityRank === 0));
  assert.ok(NPCC_STANDARD_LEVELS.filter((level) => level.roleKey === 'seller').every((level) => level.authorityRank === 0));
  assert.deepEqual(
    NPCC_STANDARD_LEVELS.filter((level) => level.roleKey === 'admin').map((level) => level.authorityRank),
    [10, 20, 30, 40],
  );
});

test('built-in Level definitions require a Role owner and reject assignment to another Role', () => {
  const profile = UserAccessProfile.create('target-user', actor('system'), 'ACTIVE');
  const authority = actor('owner-1');
  const seller = RoleDefinition.create({
    id: 'pcc.role.support', key: 'support', name: 'Support',
    kind: RoleKind.BUILT_IN, rank: 0, createdBy: 'owner-1',
  }, authority);
  const customerLevel = LevelDefinition.create({
    id: 'pcc.level.customer.new', key: 'customer.new', name: 'NEW',
    kind: LevelKind.BUILT_IN, rank: 0, roleKey: 'customer',
  }, authority);
  profile.assignRole(seller, authority, 'Assign support role');

  assert.throws(
    () => profile.assignLevel(seller, customerLevel, authority),
    (error) => error?.code === 'PCC_USERS_ROLE_LEVEL_MISMATCH',
  );
  assert.equal(profile.getLevelAssignments().length, 0);
});

test('built-in Level definitions cannot be created without an owning Role key', () => {
  assert.throws(
    () => LevelDefinition.create({
      id: 'pcc.level.orphan', key: 'orphan.level', name: 'Orphan',
      kind: LevelKind.BUILT_IN, rank: 0,
    }, actor('owner-1')),
    (error) => error?.code === 'PCC_USERS_INVALID_LEVEL',
  );
});

test('system-provisioned roles cannot be assigned through the ordinary Role assignment path', () => {
  const profile = UserAccessProfile.create('target-user', actor('system'), 'ACTIVE');
  const authority = actor('owner-1');
  const developer = RoleDefinition.create({
    id: 'pcc.role.developer', key: 'developer', name: 'Developer',
    kind: RoleKind.BUILT_IN, rank: 0, assignable: false, createdBy: 'owner-1',
  }, authority);

  assert.throws(
    () => profile.assignRole(developer, authority, 'Attempt developer role assignment'),
    (error) => error?.code === 'PCC_USERS_ROLE_PROVISIONING_REQUIRED',
  );
  assert.equal(profile.getRoleAssignments().length, 0);
});


test('legacy persisted unbound built-in Levels remain readable but cannot be assigned', () => {
  const profile = UserAccessProfile.create('legacy-target', actor('system'), 'ACTIVE');
  const authority = actor('owner-1');
  const role = RoleDefinition.create({
    id: 'legacy-role', key: 'legacy.role', name: 'Legacy Role',
    kind: RoleKind.BUILT_IN, rank: 0, createdBy: 'owner-1',
  }, authority);
  const legacyLevel = LevelDefinition.restore({
    id: 'legacy-level', key: 'legacy.level', name: 'Legacy Level',
    kind: LevelKind.BUILT_IN, rank: 0, protectedLevel: true,
    active: true, version: 1,
  });
  profile.assignRole(role, authority, 'Assign role');

  assert.throws(
    () => profile.assignLevel(role, legacyLevel, authority),
    (error) => error?.code === 'PCC_USERS_ROLE_LEVEL_MISMATCH',
  );
  assert.equal(profile.getLevelAssignments().length, 0);
});
