import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AccessScope, ActorContext, AuthorityCeiling, LevelDefinition, LevelKind,
  PCCUsersDomainException, RoleDefinition, RoleKind, UserAccessProfile, UserId, PermissionGrant, PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { AssignUserLevelUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/AssignUserLevel.use-case.ts';
import { RevokeUserLevelUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/RevokeUserLevel.use-case.ts';

const actor = (id, overrides = {}) => {
  const scopes=[AccessScope.create('PLATFORM','*')];
  const capabilities={mayProvisionUserAccessProfile:true,mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayAssignRoles:true,mayAssignLevels:true,mayRevokeAccess:true,...overrides};
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:AccessScope.create('PLATFORM',required.resource),source:'DIRECT'}));
  return new ActorContext(UserId.create(id),AuthorityCeiling.create({maxRoleRank:100,maxLevelRank:40,scopes,permissionGrants,...capabilities}),new Date());
};

function harness({ targetUserId = 'level-target' } = {}) {
  const profileRecords = new Map(), roleRecords = new Map(), levelRecords = new Map(), receipts = new Map(), committedEvents = [];
  const keyOf = context => `${context.commandName}:${context.idempotencyKey}`;
  const profiles = {
    async findByUserId(id) {
      const current = profileRecords.get(id.getValue());
      return current ? UserAccessProfile.restore(current.toSnapshot()) : null;
    },
    async saveIdempotent(profile, expectedVersion, context) {
      const key = keyOf(context), prior = receipts.get(key);
      if (prior) {
        if (prior.requestFingerprint !== context.requestFingerprint) throw Object.assign(new Error('Idempotency conflict'), { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
        return { replayed: true, result: prior.result };
      }
      const current = profileRecords.get(profile.userId.getValue());
      if (!current || current.version !== expectedVersion) throw Object.assign(new Error('Concurrency conflict'), { code: 'PCC_USERS_CONCURRENCY_CONFLICT' });
      const snapshot = profile.toSnapshot();
      const result = { aggregateType: 'USER_ACCESS_PROFILE', aggregateId: profile.userId.getValue(), snapshot };
      committedEvents.push(...profile.peekDomainEvents().map(event => event.payload));
      profile.pullDomainEvents();
      profileRecords.set(profile.userId.getValue(), UserAccessProfile.restore(snapshot));
      receipts.set(key, { requestFingerprint: context.requestFingerprint, result });
      return { replayed: false, result };
    },
  };
  const roles = { async findById(id) { return roleRecords.get(id.getValue()) ?? null; } };
  const levels = { async findById(id) { return levelRecords.get(id.getValue()) ?? null; } };
  const idempotency = {
    async find(context) {
      const receipt = receipts.get(keyOf(context));
      if (!receipt) return null;
      if (receipt.requestFingerprint !== context.requestFingerprint) throw Object.assign(new Error('Idempotency conflict'), { code: 'PCC_USERS_IDEMPOTENCY_CONFLICT' });
      return receipt;
    },
  };
  const definitionActor = actor('definition-owner');
  const role = RoleDefinition.create({ id: 'pcc.role.support', key: 'support', name: 'Support', kind: RoleKind.BUILT_IN, rank: 0, createdBy: 'definition-owner' }, definitionActor);
  const level = LevelDefinition.create({ id: 'pcc.level.support.standard', key: 'support.standard', name: 'Standard', kind: LevelKind.BUILT_IN, rank: 0, roleKey: 'support' }, definitionActor);
  roleRecords.set(role.id.getValue(), role);
  levelRecords.set(level.id.getValue(), level);
  const provisioned = UserAccessProfile.create(targetUserId, actor('system'), 'ACTIVE');
  provisioned.assignRole(role, actor('initial-assigner'), 'Initial support role assignment');
  profileRecords.set(targetUserId, provisioned);
  return { profiles, roles, levels, idempotency, profileRecords, roleRecords, levelRecords, receipts, committedEvents, role, level, targetUserId };
}

test('Level assignment records its reason, persists idempotently and replays the committed result', async () => {
  const h = harness();
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Assign standard support level', actor: actor('access-owner'),
    idempotencyKey: 'level-assign-0001', expectedVersion: 2,
  };
  const first = await useCase.execute(command);
  assert.equal(first.replayed, false);
  assert.equal(first.profile.version, 3);
  assert.equal(first.profile.levels.length, 1);
  assert.equal(first.profile.levels[0].levelId, h.level.id.getValue());
  assert.equal(h.committedEvents.at(-1).reason, command.reason);
  const replay = await useCase.execute(command);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.profile, first.profile);
  assert.equal(h.profileRecords.get(h.targetUserId).version, 3);
  assert.equal(h.committedEvents.length, 1);
});

test('lower authority cannot assign or revoke Levels on a target with a higher Admin Level', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, adminRole: true, createdBy: 'definition-owner',
  }, actor('definition-owner'));
  const ownerLevel = LevelDefinition.create({
    id: 'pcc.level.admin.owner', key: 'admin.owner', name: 'Owner',
    kind: LevelKind.BUILT_IN, rank: 40, roleKey: 'admin',
  }, actor('definition-owner'));
  const advancedSupport = LevelDefinition.create({
    id: 'pcc.level.support.advanced', key: 'support.advanced', name: 'Advanced',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'support',
  }, actor('definition-owner'));
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  h.levelRecords.set(ownerLevel.id.getValue(), ownerLevel);
  h.levelRecords.set(advancedSupport.id.getValue(), advancedSupport);

  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignLevel(h.role, h.level, actor('initial-support-level'), undefined, undefined, 'Initial support Level');
  profile.assignRole(adminRole, actor('initial-admin-appoint', { mayAppointAdmins: true }), 'Initial Admin appointment');
  profile.assignLevel(adminRole, ownerLevel, actor('initial-owner-level', { mayManageAdminLevels: true }), undefined, undefined, 'Initial Owner Level');
  h.profileRecords.set(h.targetUserId, profile);

  const lowerAuthority = actor('high-access-admin', { maxRoleRank: 100, maxLevelRank: 30 });
  const assign = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => assign.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: advancedSupport.id.getValue(),
    reason: 'Attempt to modify lower Level under higher target', actor: lowerAuthority,
    idempotencyKey: 'level-hierarchy-deny-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');

  const revoke = new RevokeUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => revoke.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Attempt to revoke lower Level under higher target',
    actor: actor('high-access-admin', { maxRoleRank: 100, maxLevelRank: 30, mayRevokeAccess: true }),
    idempotencyKey: 'level-hierarchy-deny-0002', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_OUT_OF_HIERARCHY');
  assert.equal(h.profileRecords.get(h.targetUserId).version, profile.version);
});

test('missing target Level definition fails closed before Level mutation', async () => {
  const h = harness();
  const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
  profile.assignLevel(h.role, h.level, actor('initial-level'), undefined, undefined, 'Existing Level');
  h.profileRecords.set(h.targetUserId, profile);
  h.levelRecords.delete(h.level.id.getValue());

  const replacement = LevelDefinition.create({
    id: 'pcc.level.support.replacement', key: 'support.replacement', name: 'Replacement',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'support',
  }, actor('definition-owner'));
  h.levelRecords.set(replacement.id.getValue(), replacement);
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: replacement.id.getValue(),
    reason: 'Attempt with unresolved target Level', actor: actor('access-owner'),
    idempotencyKey: 'level-hierarchy-unresolved-0001', expectedVersion: profile.version,
  }), error => error?.code === 'PCC_USERS_TARGET_AUTHORITY_UNRESOLVED');
  assert.equal(h.profileRecords.get(h.targetUserId).version, profile.version);
});

test('Level revocation is idempotent and preserves the revocation reason', async () => {
  const h = harness();
  const assign = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assign.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Assign standard level', actor: actor('access-owner'),
    idempotencyKey: 'level-assign-0002', expectedVersion: 2,
  });
  const revoke = new RevokeUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Level no longer required', actor: actor('access-owner'),
    idempotencyKey: 'level-revoke-0001', expectedVersion: 3,
  };
  const first = await revoke.execute(command);
  const replay = await revoke.execute(command);
  assert.equal(first.replayed, false);
  assert.equal(first.profile.version, 4);
  assert.equal(first.profile.levels[0].status, 'REVOKED');
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.profile, first.profile);
  assert.equal(h.committedEvents.at(-1).reason, command.reason);
});

test('Level assignment rejects a Level owned by another Role and stale versions', async () => {
  const h = harness();
  const wrongLevel = LevelDefinition.create({
    id: 'pcc.level.customer.normal', key: 'customer.normal', name: 'Normal',
    kind: LevelKind.BUILT_IN, rank: 0, roleKey: 'customer',
  }, actor('definition-owner'));
  h.levelRecords.set(wrongLevel.id.getValue(), wrongLevel);
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: wrongLevel.id.getValue(),
    reason: 'Wrong role level', actor: actor('access-owner'),
    idempotencyKey: 'level-mismatch-0001', expectedVersion: 2,
  }), error => error?.code === 'PCC_USERS_ROLE_LEVEL_MISMATCH');
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Stale command', actor: actor('access-owner'),
    idempotencyKey: 'level-stale-0001', expectedVersion: 99,
  }), error => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_CONCURRENCY_CONFLICT');
  assert.equal(h.profileRecords.get(h.targetUserId).version, 2);
});

test('a Role cannot hold two overlapping Level assignments, even when the Level definitions differ', async () => {
  const h = harness();
  const secondLevel = LevelDefinition.create({
    id: 'pcc.level.support.experienced',
    key: 'support.experienced',
    name: 'Experienced',
    kind: LevelKind.BUILT_IN,
    rank: 10,
    roleKey: 'support',
  }, actor('definition-owner'));
  h.levelRecords.set(secondLevel.id.getValue(), secondLevel);
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const first = await useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Assign standard support level', actor: actor('access-owner'),
    idempotencyKey: 'level-exclusive-first-0001', expectedVersion: 2,
  });
  assert.equal(first.profile.version, 3);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: secondLevel.id.getValue(),
    reason: 'Attempt overlapping higher support level', actor: actor('access-owner'),
    idempotencyKey: 'level-exclusive-second-0001', expectedVersion: 3,
  }), error => error?.code === 'PCC_USERS_LEVEL_ALREADY_ASSIGNED');
  assert.equal(h.profileRecords.get(h.targetUserId).version, 3);
  assert.equal(h.profileRecords.get(h.targetUserId).toSnapshot().levels.length, 1);
});

test('non-overlapping scheduled Levels for the same Role are allowed', async () => {
  const h = harness();
  const secondLevel = LevelDefinition.create({
    id: 'pcc.level.support.experienced',
    key: 'support.experienced',
    name: 'Experienced',
    kind: LevelKind.BUILT_IN,
    rank: 10,
    roleKey: 'support',
  }, actor('definition-owner'));
  h.levelRecords.set(secondLevel.id.getValue(), secondLevel);
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const first = await useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Schedule standard support level', actor: actor('access-owner'),
    idempotencyKey: 'level-schedule-first-0001', expectedVersion: 2,
    period: { startsAt: '2027-01-01T00:00:00.000Z', endsAt: '2027-02-01T00:00:00.000Z' },
  });
  assert.equal(first.profile.levels[0].status, 'SCHEDULED');
  const second = await useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: secondLevel.id.getValue(),
    reason: 'Schedule experienced support level', actor: actor('access-owner'),
    idempotencyKey: 'level-schedule-second-0001', expectedVersion: 3,
    period: { startsAt: '2027-02-01T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z' },
  });
  assert.equal(second.profile.version, 4);
  assert.deepEqual(second.profile.levels.map(item => item.status), ['SCHEDULED', 'SCHEDULED']);
});

test('Admin Level management remains independent from Admin Role appointment', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, adminRole: true, createdBy: 'definition-owner',
  }, actor('definition-owner'));
  const adminLevel = LevelDefinition.create({
    id: 'pcc.level.admin.standard', key: 'admin.standard', name: 'Standard',
    kind: LevelKind.BUILT_IN, rank: 20, roleKey: 'admin',
  }, actor('definition-owner'));
  const profile = UserAccessProfile.create(h.targetUserId, actor('system'), 'ACTIVE');
  profile.assignRole(adminRole, actor('appointing-owner', { mayAppointAdmins: true }), 'Approved Admin appointment');
  h.profileRecords.set(h.targetUserId, profile);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  h.levelRecords.set(adminLevel.id.getValue(), adminLevel);
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: adminRole.id.getValue(), levelId: adminLevel.id.getValue(),
    reason: 'Admin level update', actor: actor('access-owner', { mayManageAdminLevels: false }),
    idempotencyKey: 'admin-level-denied-0001', expectedVersion: 2,
  }), error => error?.code === 'PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED');
  const accepted = await useCase.execute({
    userId: h.targetUserId, roleId: adminRole.id.getValue(), levelId: adminLevel.id.getValue(),
    reason: 'Approved Admin level assignment', actor: actor('access-owner', { mayManageAdminLevels: true }),
    idempotencyKey: 'admin-level-allowed-0001', expectedVersion: 2,
  });
  assert.equal(accepted.profile.levels.length, 1);
});

test('Admin Level revocation requires mayManageAdminLevels independently of generic revoke authority', async () => {
  const h = harness();
  const adminRole = RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin', kind: RoleKind.BUILT_IN,
    rank: 100, adminRole: true, createdBy: 'definition-owner',
  }, actor('definition-owner'));
  const adminLevel = LevelDefinition.create({
    id: 'pcc.level.admin.standard', key: 'admin.standard', name: 'Standard',
    kind: LevelKind.BUILT_IN, rank: 20, roleKey: 'admin',
  }, actor('definition-owner'));
  const profile = UserAccessProfile.create(h.targetUserId, actor('system'), 'ACTIVE');
  profile.assignRole(adminRole, actor('appointing-owner', { mayAppointAdmins: true }), 'Approved Admin appointment');
  profile.assignLevel(adminRole, adminLevel, actor('level-owner', { mayManageAdminLevels: true }), undefined, undefined, 'Initial Admin level');
  h.profileRecords.set(h.targetUserId, profile);
  h.roleRecords.set(adminRole.id.getValue(), adminRole);
  h.levelRecords.set(adminLevel.id.getValue(), adminLevel);
  const revoke = new RevokeUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  const command = {
    userId: h.targetUserId, roleId: adminRole.id.getValue(), levelId: adminLevel.id.getValue(),
    reason: 'Remove elevated Admin level', actor: actor('access-owner', { mayRevokeAccess: true, mayManageAdminLevels: false }),
    idempotencyKey: 'admin-level-revoke-denied-0001', expectedVersion: 3,
  };
  await assert.rejects(() => revoke.execute(command), error => error?.code === 'PCC_USERS_ADMIN_LEVEL_MANAGEMENT_DENIED');
  assert.equal(h.profileRecords.get(h.targetUserId).version, 3);
  const accepted = await revoke.execute({
    ...command,
    actor: actor('access-owner', { mayRevokeAccess: true, mayManageAdminLevels: true }),
    idempotencyKey: 'admin-level-revoke-allowed-0001',
  });
  assert.equal(accepted.profile.version, 4);
  assert.equal(accepted.profile.levels[0].status, 'REVOKED');
});

test('Level assignment prevents self-escalation', async () => {
  const h = harness({ targetUserId: 'access-owner' });
  const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
  await assert.rejects(() => useCase.execute({
    userId: h.targetUserId, roleId: h.role.id.getValue(), levelId: h.level.id.getValue(),
    reason: 'Attempt self escalation', actor: actor(h.targetUserId),
    idempotencyKey: 'level-self-escalation-0001', expectedVersion: 2,
  }), error => error?.code === 'PCC_USERS_SELF_ESCALATION');
});


test('generic Level assignment cannot bypass trusted Seller, BOT or Developer provisioning', async () => {
  const h = harness();
  const protectedRoles = [
    { id: 'pcc.role.seller', key: 'seller', levelId: 'pcc.level.seller.active', levelKey: 'seller.active' },
    { id: 'pcc.role.bot', key: 'bot', levelId: null, levelKey: null },
    { id: 'pcc.role.developer', key: 'developer', levelId: 'pcc.level.developer.lead', levelKey: 'developer.lead' },
  ];

  for (const [index, item] of protectedRoles.entries()) {
    if (!item.levelId) continue;
    const role = RoleDefinition.create({
      id: item.id, key: item.key, name: item.key, kind: RoleKind.BUILT_IN,
      rank: 0, assignable: true, createdBy: 'definition-owner',
    }, actor('definition-owner'));
    const level = LevelDefinition.create({
      id: item.levelId, key: item.levelKey, name: item.levelKey,
      kind: LevelKind.BUILT_IN, rank: 0, roleKey: item.key,
    }, actor('definition-owner'));
    h.roleRecords.set(role.id.getValue(), role);
    h.levelRecords.set(level.id.getValue(), level);

    const profile = await h.profiles.findByUserId(UserId.create(h.targetUserId));
    const snapshot = profile.toSnapshot();
    snapshot.roles.push({
      roleId: role.id.getValue(), assignedBy: 'trusted-seller-or-system-provisioner',
      period: { startsAt: new Date(Date.now() - 1000), endsAt: null }, status: 'ACTIVE',
    });
    h.profileRecords.set(h.targetUserId, UserAccessProfile.restore(snapshot));

    const useCase = new AssignUserLevelUseCase(h.profiles, h.roles, h.levels, h.idempotency);
    await assert.rejects(() => useCase.execute({
      userId: h.targetUserId, roleId: role.id.getValue(), levelId: level.id.getValue(),
      reason: 'Attempt to bypass trusted provisioning', actor: actor('access-owner'),
      idempotencyKey: 'protected-level-deny-' + index, expectedVersion: snapshot.version,
    }), error => error?.code === 'PCC_USERS_ROLE_PROVISIONING_REQUIRED');
    assert.equal(h.profileRecords.get(h.targetUserId).version, snapshot.version);
  }
});
