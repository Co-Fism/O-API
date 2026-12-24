import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccessScope,
  ActorContext,
  AssignmentPeriod,
  AuthorityCeiling,
  LevelDefinition,
  LevelKind,
  PCCUsersDomainException,
  RoleDefinition,
  RoleId,
  RoleKind,
  UserAccessProfile,
  UserId,
  PermissionGrant,
  PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { AssignUserRoleUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/AssignUserRole.use-case.ts';
import { RevokeUserRoleUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/RevokeUserRole.use-case.ts';

const actor = (id, overrides = {}) => {
  const scopes=[AccessScope.create('PLATFORM','*')];
  const capabilities={
    mayProvisionUserAccessProfile:true,mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,
    mayAssignRoles:true,mayAssignLevels:true,mayRevokeAccess:true,...overrides,
  };
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:AccessScope.create('PLATFORM',required.resource),source:'DIRECT'}));
  return new ActorContext(UserId.create(id),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:40,scopes,permissionGrants,...capabilities,
  }),new Date());
};

function harness({ targetUserId = 'target-user' } = {}) {
  const profileRecords = new Map();
  const roleRecords = new Map();
  const levelRecords = new Map();
  const receipts = new Map();
  const committedEvents = [];
  const keyOf = context => `${context.commandName}:${context.idempotencyKey}`;

  const profiles = {
    async findByUserId(id) {
      const current = profileRecords.get(id.getValue());
      return current ? UserAccessProfile.restore(current.toSnapshot()) : null;
    },
    async saveIdempotent(profile, expectedVersion, context) {
      const key = keyOf(context);
      const prior = receipts.get(key);
      if (prior) {
        if (prior.requestFingerprint !== context.requestFingerprint) {
          const error = new Error('Idempotency conflict');
          error.code = 'PCC_USERS_IDEMPOTENCY_CONFLICT';
          throw error;
        }
        return { replayed: true, result: prior.result };
      }
      const current = profileRecords.get(profile.userId.getValue());
      if (!current || current.version !== expectedVersion) {
        const error = new Error('Concurrency conflict');
        error.code = 'PCC_USERS_CONCURRENCY_CONFLICT';
        throw error;
      }
      const snapshot = profile.toSnapshot();
      const result = { aggregateType: 'USER_ACCESS_PROFILE', aggregateId: profile.userId.getValue(), snapshot };
      committedEvents.push(...profile.peekDomainEvents().map(event => event.payload));
      profile.pullDomainEvents();
      profileRecords.set(profile.userId.getValue(), UserAccessProfile.restore(snapshot));
      receipts.set(key, { requestFingerprint: context.requestFingerprint, result });
      return { replayed: false, result };
    },
  };
  const roles = {
    async findById(id) { return roleRecords.get(id.getValue()) ?? null; },
  };
  const levels = {
    async findById(id) { return levelRecords.get(id.getValue()) ?? null; },
  };
  const idempotency = {
    async find(context) {
      const receipt = receipts.get(keyOf(context));
      if (!receipt) return null;
      if (receipt.requestFingerprint !== context.requestFingerprint) {
        const error = new Error('Idempotency conflict');
        error.code = 'PCC_USERS_IDEMPOTENCY_CONFLICT';
        throw error;
      }
      return receipt;
    },
  };

  const provisioner = actor('system');
  const profile = UserAccessProfile.create(targetUserId, provisioner, 'ACTIVE');
  profileRecords.set(targetUserId, profile);
  const assignActor = actor('access-owner');
  const role = RoleDefinition.create({
    id: 'pcc.role.support',
    key: 'support',
    name: 'Support',
    kind: RoleKind.BUILT_IN,
    rank: 0,
    createdBy: 'access-owner',
  }, assignActor);
  roleRecords.set(role.id.getValue(), role);

  return { profiles, roles, levels, idempotency, profileRecords, roleRecords, levelRecords, receipts, committedEvents, assignActor, role, targetUserId };
}

test('Role assignment is persisted idempotently with reason and expected version', async () => {
  const h = harness();
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId,
    roleId: h.role.id.getValue(),
    reason: 'Provide customer support coverage',
    actor: h.assignActor,
    idempotencyKey: 'role-assign-0001',
    expectedVersion: 1,
  };

  const first = await useCase.execute(command);
  assert.equal(first.replayed, false);
  assert.equal(first.profile.version, 2);
  assert.equal(first.profile.roles.length, 1);
  assert.equal(first.profile.roles[0].roleId, h.role.id.getValue());
  assert.equal(h.committedEvents.at(-1).reason, command.reason);

  const replay = await useCase.execute(command);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.profile, first.profile);
  assert.equal(h.profileRecords.get(h.targetUserId).version, 2);
  assert.equal(h.committedEvents.filter(event => event.roleId === h.role.id.getValue()).length, 1);
});

test('Role assignment rejects missing reason and stale profile versions before mutation', async () => {
  const h = harness();
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);

  await assert.rejects(
    () => useCase.execute({
      userId: h.targetUserId, roleId: h.role.id.getValue(), reason: ' ',
      actor: h.assignActor, idempotencyKey: 'role-assign-0002', expectedVersion: 1,
    }),
    error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_ROLE_REASON_INVALID',
  );
  await assert.rejects(
    () => useCase.execute({
      userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Assign role',
      actor: h.assignActor, idempotencyKey: 'role-assign-0003', expectedVersion: 9,
    }),
    error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_CONCURRENCY_CONFLICT',
  );
  assert.equal(h.profileRecords.get(h.targetUserId).version, 1);
});

test('Role commands reject self-targets before hierarchy evaluation', async () => {
  const h = harness();
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Attempt self assignment',
    actor: actor(h.targetUserId), idempotencyKey: 'self-role-assign-0001', expectedVersion: 1,
  }), error => error?.code === 'PCC_USERS_SELF_ESCALATION');
  assert.equal(h.profileRecords.get(h.targetUserId).version, 1);
});

test('Admin Role appointment remains separate and requires mayAppointAdmins', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin',
    key: 'admin',
    name: 'Admin',
    kind: RoleKind.BUILT_IN,
    rank: 100,
    adminRole: true,
    createdBy: 'access-owner',
  }, h.assignActor);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);

  await assert.rejects(
    () => useCase.execute({
      userId: h.targetUserId, roleId: adminRole.id.getValue(), reason: 'Admin appointment',
      actor: actor('access-owner', { mayAppointAdmins: false }),
      idempotencyKey: 'admin-assign-0001', expectedVersion: 1,
    }),
    error => error?.code === 'PCC_USERS_ADMIN_APPOINTMENT_DENIED',
  );

  const approved = await useCase.execute({
    userId: h.targetUserId, roleId: adminRole.id.getValue(), reason: 'Approved admin appointment',
    actor: actor('access-owner', { mayAppointAdmins: true }),
    idempotencyKey: 'admin-assign-0002', expectedVersion: 1,
  });
  assert.equal(approved.profile.roles.length, 1);
});

test('built-in Role and Level definitions remain protected across creation and restore', async () => {
  assert.throws(() => RoleDefinition.create({
    id: 'pcc.role.mutable-built-in', key: 'support.mutable', name: 'Mutable Support',
    kind: RoleKind.BUILT_IN, rank: 10, protected: false, createdBy: 'definition-owner',
  }, actor('definition-owner')), error => error?.code === 'PCC_USERS_BUILT_IN_ROLE_MUST_BE_PROTECTED');

  assert.throws(() => LevelDefinition.create({
    id: 'pcc.level.mutable-built-in', key: 'support.mutable', name: 'Mutable Level',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'support', protected: false,
  }, actor('definition-owner')), error => error?.code === 'PCC_USERS_BUILT_IN_LEVEL_MUST_BE_PROTECTED');

  const restoredRole = RoleDefinition.restore({
    id: 'pcc.role.legacy-unprotected', key: 'support.legacy', name: 'Legacy Support',
    kind: RoleKind.BUILT_IN, rank: 10, protectedRole: false, adminRole: false,
    permissions: [], createdBy: 'definition-owner', active: true, version: 1,
  });
  assert.throws(() => restoredRole.rename('Modified Legacy Support', actor('definition-owner')),
    error => error?.code === 'PCC_USERS_PROTECTED_ROLE');

  const restoredLevel = LevelDefinition.restore({
    id: 'pcc.level.legacy-unprotected', key: 'support.legacy', name: 'Legacy Level',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'support',
    protectedLevel: false, active: true, version: 1,
  });
  assert.throws(() => restoredLevel.changeRank(20, actor('definition-owner')),
    error => error?.code === 'PCC_USERS_PROTECTED_LEVEL');
});

test('only the canonical built-in Admin Role can carry appointment authority', async () => {
  const definitionActor = actor('definition-owner', { mayCreateCustomRoles: true });
  assert.throws(() => RoleDefinition.create({
    id: 'pcc.role.custom.operator', key: 'operator', name: 'Operator',
    kind: RoleKind.CUSTOM, rank: 10, adminRole: true, createdBy: 'definition-owner',
  }, definitionActor), error => error?.code === 'PCC_USERS_INVALID_ADMIN_ROLE_DEFINITION');

  assert.throws(() => RoleDefinition.create({
    id: 'pcc.role.custom.admin', key: 'admin', name: 'Custom Admin',
    kind: RoleKind.CUSTOM, rank: 10, createdBy: 'definition-owner',
  }, definitionActor), error => error?.code === 'PCC_USERS_INVALID_ADMIN_ROLE_DEFINITION');

  const canonicalAdmin = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin',
    kind: RoleKind.BUILT_IN, rank: 100, createdBy: 'definition-owner',
  }, definitionActor);
  assert.equal(canonicalAdmin.isAdminRole(), true);

  assert.throws(() => RoleDefinition.restore({
    id: 'pcc.role.persisted-forged-admin', key: 'operator', name: 'Forged Admin',
    kind: RoleKind.CUSTOM, rank: 10, protectedRole: false, adminRole: true,
    permissions: [], createdBy: 'definition-owner', active: true, version: 1,
  }), error => error?.code === 'PCC_USERS_INVALID_ADMIN_ROLE_SNAPSHOT');
});

test('lower authority cannot mutate a target with a higher scheduled Admin Level', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, adminRole: true, createdBy: 'access-owner',
  }, h.assignActor);
  const ownerLevel = LevelDefinition.create({
    id: 'pcc.level.admin.owner', key: 'admin.owner', name: 'Owner',
    kind: LevelKind.BUILT_IN, rank: 40, roleKey: 'admin',
  }, h.assignActor);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  h.levelRecords.set(ownerLevel.id.getValue(), ownerLevel);

  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  const future = AssignmentPeriod.create(new Date('2027-01-01T00:00:00.000Z'), new Date('2027-02-01T00:00:00.000Z'));
  profile.assignRole(adminRole, actor('initial-admin-appoint', { mayAppointAdmins: true }), 'Scheduled Admin appointment', future);
  profile.assignLevel(adminRole, ownerLevel, actor('initial-owner-level', { mayManageAdminLevels: true }), future, undefined, 'Scheduled Owner Level');
  h.profileRecords.set(h.targetUserId, profile);

  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const lowerAuthority = actor('high-access-admin', { maxRoleRank: 100, maxLevelRank: 30 });
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Attempt to modify higher authority',
    actor: lowerAuthority,
    idempotencyKey: 'hierarchy-deny-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Higher Role ceiling cannot compensate for lower Level ceiling',
    actor: actor('cross-axis-admin', { maxRoleRank: 101, maxLevelRank: 30 }),
    idempotencyKey: 'hierarchy-cross-axis-deny-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Attempt to modify equal authority',
    actor: actor('owner-peer', { maxRoleRank: 100, maxLevelRank: 40 }),
    idempotencyKey: 'hierarchy-equal-deny-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');

  const revoke = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => revoke.execute({
    userId: h.targetUserId, roleId: adminRole.id.getValue(), reason: 'Attempt to revoke higher authority',
    actor: actor('high-access-admin', { maxRoleRank: 100, maxLevelRank: 30, mayRevokeAccess: true, mayAppointAdmins: true, mayManageAdminLevels: true }),
    idempotencyKey: 'hierarchy-deny-0002', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');
  assert.equal(h.profileRecords.get(h.targetUserId).version, profile.version);
});

test('unresolvable existing target Role definitions fail closed before mutation', async () => {
  const h = harness();
  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignRole(h.role, h.assignActor, 'Existing support authority');
  h.profileRecords.set(h.targetUserId, profile);
  h.roleRecords.delete(h.role.id.getValue());

  const additionalRole = RoleDefinition.create({
    id: 'pcc.role.customer', key: 'customer', name: 'Customer',
    kind: RoleKind.BUILT_IN, rank: 0, createdBy: 'access-owner',
  }, h.assignActor);
  h.roleRecords.set(additionalRole.id.getValue(), additionalRole);
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: additionalRole.id.getValue(), reason: 'Attempt with unresolved target authority',
    actor: actor('access-owner'), idempotencyKey: 'hierarchy-unresolved-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_UNRESOLVED');
  assert.equal(h.profileRecords.get(h.targetUserId).version, profile.version);
});

test('Admin Role revocation requires appointment authority and separate Admin Level authority', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, adminRole: true, createdBy: 'access-owner',
  }, h.assignActor);
  const standardLevel = LevelDefinition.create({
    id: 'pcc.level.admin.standard', key: 'admin.standard', name: 'Standard',
    kind: LevelKind.BUILT_IN, rank: 20, roleKey: 'admin',
  }, h.assignActor);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  h.levelRecords.set(standardLevel.id.getValue(), standardLevel);

  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignRole(adminRole, actor('initial-admin-appoint', { mayAppointAdmins: true }), 'Initial Admin appointment');
  profile.assignLevel(adminRole, standardLevel, actor('initial-admin-level', { mayManageAdminLevels: true }), undefined, undefined, 'Initial Admin level');
  h.profileRecords.set(h.targetUserId, profile);

  const useCase = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId, roleId: adminRole.id.getValue(), reason: 'Remove Admin access',
    actor: actor('access-owner', { mayRevokeAccess: true, mayAppointAdmins: false, mayManageAdminLevels: true }),
    idempotencyKey: 'admin-revoke-deny-0001', expectedVersion: profile.version,
  };
  await assert.rejects(() => useCase.execute(command), error => error?.code === 'PCC_USERS_ADMIN_APPOINTMENT_REVOCATION_DENIED');

  await assert.rejects(() => useCase.execute({
    ...command,
    actor: actor('access-owner', { mayRevokeAccess: true, mayAppointAdmins: true, mayManageAdminLevels: false }),
    idempotencyKey: 'admin-revoke-deny-0002',
  }), error => error?.code === 'PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED');

  const approved = await useCase.execute({
    ...command,
    actor: actor('owner', { mayRevokeAccess: true, mayAppointAdmins: true, mayManageAdminLevels: true }),
    idempotencyKey: 'admin-revoke-allow-0001',
  });
  assert.equal(approved.profile.roles[0].status, 'REVOKED');
  assert.equal(approved.profile.levels[0].status, 'REVOKED');
});

test('Admin appointment removal without dependent Levels does not require Admin Level authority', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, createdBy: 'access-owner',
  }, h.assignActor);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignRole(adminRole, actor('initial-admin-appoint', { mayAppointAdmins: true }), 'Initial Admin appointment');
  h.profileRecords.set(h.targetUserId, profile);

  const revoke = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const result = await revoke.execute({
    userId: h.targetUserId, roleId: adminRole.id.getValue(), reason: 'Remove Admin appointment without a Level',
    actor: actor('owner', { mayRevokeAccess: true, mayAppointAdmins: true, mayManageAdminLevels: false }),
    idempotencyKey: 'admin-revoke-no-level-0001', expectedVersion: profile.version,
  });
  assert.equal(result.profile.roles[0].status, 'REVOKED');
  assert.equal(result.profile.levels.length, 0);
});

test('Role revocation atomically revokes dependent Levels and records reasons', async () => {
  const h = harness();
  const level = LevelDefinition.create({
    id: 'pcc.level.support.standard',
    key: 'support.standard',
    name: 'Standard',
    kind: LevelKind.BUILT_IN,
    rank: 0,
    roleKey: 'support',
  }, h.assignActor);
  h.levelRecords.set(level.id.getValue(), level);

  const initial = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  initial.assignRole(h.role, h.assignActor, 'Initial support role assignment');
  initial.assignLevel(h.role, level, h.assignActor, AssignmentPeriod.create());
  h.profileRecords.set(h.targetUserId, initial);

  const useCase = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const result = await useCase.execute({
    userId: h.targetUserId,
    roleId: h.role.id.getValue(),
    reason: 'Support responsibilities ended',
    actor: actor('access-owner', { mayRevokeAccess: true }),
    idempotencyKey: 'role-revoke-0001',
    expectedVersion: 3,
  });

  assert.equal(result.replayed, false);
  assert.equal(result.profile.roles[0].status, 'REVOKED');
  assert.equal(result.profile.levels[0].status, 'REVOKED');
  assert.equal(h.committedEvents.at(-2).reason, 'Support responsibilities ended');
  assert.equal(h.committedEvents.at(-1).reason, 'Support responsibilities ended');
});

test('Role revocation is idempotent and rejects a different request under the same key', async () => {
  const h = harness();
  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignRole(h.role, h.assignActor, 'Initial assignment');
  h.profileRecords.set(h.targetUserId, profile);
  const useCase = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId, roleId: h.role.id.getValue(), reason: 'Access removed',
    actor: actor('access-owner'), idempotencyKey: 'role-revoke-0002', expectedVersion: 2,
  };

  const first = await useCase.execute(command);
  const replay = await useCase.execute(command);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.profile, first.profile);
  await assert.rejects(
    () => useCase.execute({ ...command, reason: 'Different reason' }),
    error => error?.code === 'PCC_USERS_IDEMPOTENCY_CONFLICT',
  );
});


test('Seller Role cannot be assigned through the generic PCC Role command', async () => {
  const h = harness();
  const seller = RoleDefinition.create({
    id: 'pcc.role.seller',
    key: 'seller',
    name: 'Seller',
    kind: RoleKind.BUILT_IN,
    rank: 0,
    assignable: true,
    createdBy: 'access-owner',
  }, h.assignActor);
  h.roleRecords.set(seller.id.getValue(), seller);
  const useCase = new AssignUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);

  await assert.rejects(
    () => useCase.execute({
      userId: h.targetUserId,
      roleId: seller.id.getValue(),
      reason: 'Attempt to bypass Seller Application approval',
      actor: h.assignActor,
      idempotencyKey: 'seller-role-assign-0001',
      expectedVersion: 1,
    }),
    error => error?.code === 'PCC_USERS_ROLE_PROVISIONING_REQUIRED',
  );
  assert.equal(h.profileRecords.get(h.targetUserId).version, 1);
});

test('Role revocation removes every active and scheduled assignment for that Role', async () => {
  const h = harness();
  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignRole(
    h.role,
    h.assignActor,
    'First scheduled support assignment',
    AssignmentPeriod.create(new Date('2027-01-01T00:00:00.000Z'), new Date('2027-02-01T00:00:00.000Z')),
  );
  profile.assignRole(
    h.role,
    h.assignActor,
    'Second scheduled support assignment',
    AssignmentPeriod.create(new Date('2027-02-02T00:00:00.000Z'), new Date('2027-03-01T00:00:00.000Z')),
  );
  h.profileRecords.set(h.targetUserId, profile);

  const useCase = new RevokeUserRoleUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const result = await useCase.execute({
    userId: h.targetUserId,
    roleId: h.role.id.getValue(),
    reason: 'Support responsibilities ended',
    actor: actor('access-owner', { mayRevokeAccess: true }),
    idempotencyKey: 'role-revoke-all-0001',
    expectedVersion: 3,
  });

  assert.equal(result.profile.roles.length, 2);
  assert.deepEqual(result.profile.roles.map(item => item.status), ['REVOKED', 'REVOKED']);
});
