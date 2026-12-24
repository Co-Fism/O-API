import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AccessScope,
  ActorContext,
  AuthorityCeiling,
  LevelDefinition,
  RoleDefinition,
  UserId,
  RoleKind,
  LevelKind,
  PCCUsersDomainException,
  PermissionGrant,
  PCC_USER_CAPABILITY_PERMISSION_MAP,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { NPCCStandardCatalogSeeder } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/NPCCStandardCatalogSeeder.ts';

const createActor = (overrides = {}) => {
  const scopes=[AccessScope.create('PLATFORM','*')];
  const capabilities={mayManageRoleDefinitions:true,mayManageLevelDefinitions:true,mayCreateCustomRoles:true,mayCreateCustomLevels:true,...overrides};
  const permissionGrants=Object.entries(PCC_USER_CAPABILITY_PERMISSION_MAP)
    .filter(([key])=>capabilities[key]===true)
    .map(([key,required])=>PermissionGrant.create({permissionCode:required.code,scope:AccessScope.create('PLATFORM',required.resource),source:'DIRECT'}));
  return new ActorContext(UserId.create('bootstrap-owner'),AuthorityCeiling.create({
    maxRoleRank:100,maxLevelRank:40,scopes,permissionGrants,...capabilities,
  }),new Date());
};

function createRepositories() {
  const roleRecords = new Map();
  const levelRecords = new Map();
  const roles = {
    async findByKey(key) { return roleRecords.get(key) ?? null; },
    async findById(id) { return [...roleRecords.values()].find((item) => item.id.getValue() === id.getValue()) ?? null; },
    async save(role) {
      if ([...roleRecords.values()].some((item) => item.id.equals(role.id) || item.getKey() === role.getKey())) {
        throw new Error('duplicate role');
      }
      roleRecords.set(role.getKey(), role);
    },
  };
  const levels = {
    async findByKey(key) { return levelRecords.get(key) ?? null; },
    async findById(id) { return [...levelRecords.values()].find((item) => item.id.getValue() === id.getValue()) ?? null; },
    async save(level) {
      if ([...levelRecords.values()].some((item) => item.id.equals(level.id) || item.getKey() === level.getKey())) {
        throw new Error('duplicate level');
      }
      levelRecords.set(level.getKey(), level);
    },
  };
  return { roles, levels, roleRecords, levelRecords };
}

test('NPCC standard catalog seeding is resumable and idempotent without admin appointment authority', async () => {
  const repositories = createRepositories();
  const seeder = new NPCCStandardCatalogSeeder(repositories.roles, repositories.levels);
  const actor = createActor({ mayAppointAdmins: false });

  const first = await seeder.execute(actor);
  assert.deepEqual(first, {
    createdRoles: 7,
    unchangedRoles: 0,
    createdLevels: 18,
    unchangedLevels: 0,
  });

  const second = await seeder.execute(actor);
  assert.deepEqual(second, {
    createdRoles: 0,
    unchangedRoles: 7,
    createdLevels: 0,
    unchangedLevels: 18,
  });
  assert.equal(repositories.roleRecords.get('admin').isAdminRole(), true);
  assert.equal(repositories.roleRecords.get('seller').isAssignable(), false);
  assert.equal(repositories.roleRecords.get('bot').isAssignable(), false);
  assert.equal(repositories.roleRecords.get('developer').isAssignable(), false);
});

test('NPCC standard catalog seeding fails closed on a conflicting existing definition', async () => {
  const repositories = createRepositories();
  const actor = createActor();
  const conflicting = {
    id: { getValue: () => 'legacy-user-role' },
    getKey: () => 'user',
    toSnapshot: () => ({
      id: 'legacy-user-role', key: 'user', name: 'Unexpected User Role',
      kind: RoleKind.CUSTOM, rank: 0, protectedRole: false, adminRole: false,
      assignable: true, active: true, permissions: [],
    }),
  };
  repositories.roleRecords.set('user', conflicting);

  const seeder = new NPCCStandardCatalogSeeder(repositories.roles, repositories.levels);
  await assert.rejects(
    () => seeder.execute(actor),
    (error) => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_NPCC_CATALOG_DRIFT',
  );
  assert.equal(repositories.roleRecords.get('user'), conflicting);
  assert.equal(repositories.levelRecords.size, 0);
});

test('NPCC standard catalog seeding requires both definition-management capabilities', async () => {
  const repositories = createRepositories();
  const seeder = new NPCCStandardCatalogSeeder(repositories.roles, repositories.levels);

  await assert.rejects(
    () => seeder.execute(createActor({ mayManageLevelDefinitions: false })),
    (error) => error instanceof PCCUsersDomainException && error.code === 'PCC_USERS_NPCC_CATALOG_SEED_DENIED',
  );
  assert.equal(repositories.roleRecords.size, 0);
  assert.equal(repositories.levelRecords.size, 0);
});


test('standard Role identities cannot be forged and protected provisioning roles remain non-assignable', () => {
  const definitionActor = createActor();
  assert.throws(() => RoleDefinition.create({
    id: 'pcc.role.forged-admin', key: 'admin', name: 'Forged Admin',
    kind: RoleKind.BUILT_IN, rank: 100, adminRole: true, createdBy: definitionActor.actorId.getValue(),
  }, definitionActor), error => error?.code === 'PCC_USERS_INVALID_STANDARD_ROLE_IDENTITY');
  assert.throws(() => RoleDefinition.create({
    id: 'pcc.role.admin', key: 'admin', name: 'Admin',
    kind: RoleKind.BUILT_IN, rank: 20, adminRole: true, createdBy: definitionActor.actorId.getValue(),
  }, definitionActor), error => error?.code === 'PCC_USERS_INVALID_STANDARD_ROLE_IDENTITY');

  for (const [id, key] of [
    ['pcc.role.seller', 'seller'],
    ['pcc.role.bot', 'bot'],
    ['pcc.role.developer', 'developer'],
  ]) {
    const role = RoleDefinition.create({
      id, key, name: key, kind: RoleKind.BUILT_IN, rank: 0,
      assignable: true, createdBy: definitionActor.actorId.getValue(),
    }, definitionActor);
    assert.equal(role.isAssignable(), false, key + ' must not be made assignable by caller input');
  }

  assert.throws(() => RoleDefinition.restore({
    id: 'pcc.role.bot', key: 'bot', name: 'Bot', kind: RoleKind.BUILT_IN,
    rank: 0, protectedRole: true, adminRole: false, assignable: true,
    permissions: [], createdBy: 'bootstrap-owner', active: true, version: 1,
  }), error => error?.code === 'PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT');

  assert.throws(() => RoleDefinition.restore({
    id: 'pcc.role.forged-admin', key: 'admin', name: 'Forged Admin',
    kind: RoleKind.BUILT_IN, rank: 100, protectedRole: true, adminRole: true,
    assignable: true, permissions: [], createdBy: 'bootstrap-owner', active: true, version: 1,
  }), error => error?.code === 'PCC_USERS_INVALID_STANDARD_ROLE_SNAPSHOT');
});

test('standard Level identity, owning Role and authority rank cannot be forged on create or restore', () => {
  const definitionActor = createActor();
  assert.throws(() => LevelDefinition.create({
    id: 'pcc.level.customer.new', key: 'customer.new', name: 'Forged Customer Level',
    kind: LevelKind.BUILT_IN, rank: 40, roleKey: 'admin',
  }, definitionActor), error => error?.code === 'PCC_USERS_INVALID_STANDARD_LEVEL_IDENTITY');

  assert.throws(() => LevelDefinition.restore({
    id: 'pcc.level.admin.owner', key: 'admin.owner', name: 'Owner',
    kind: LevelKind.BUILT_IN, rank: 10, roleKey: 'admin',
    protectedLevel: true, active: true, version: 1,
  }), error => error?.code === 'PCC_USERS_INVALID_STANDARD_LEVEL_SNAPSHOT');

  assert.throws(() => LevelDefinition.restore({
    id: 'pcc.level.admin.owner', key: 'admin.owner', name: 'Owner',
    kind: LevelKind.BUILT_IN, rank: 40, roleKey: 'customer',
    protectedLevel: true, active: true, version: 1,
  }), error => error?.code === 'PCC_USERS_INVALID_STANDARD_LEVEL_SNAPSHOT');
});
