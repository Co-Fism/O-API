import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import {
  AccessScope,
  ActorContext,
  AuthorityCeiling,
  RoleDefinition,
  RoleKind,
  UserAccessProfile,
  UserId,
} from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Domain/index.ts';
import { AssignUserRoleUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/AssignUserRole.use-case.ts';
import { RevokeUserRoleUseCase } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Application/Services/RevokeUserRole.use-case.ts';
import { MongoPCCUsersAggregateCommitter } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.ts';
import { MongoUserAccessProfileRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoUserAccessProfile.repository.ts';
import { MongoRoleDefinitionRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoRoleDefinition.repository.ts';
import { MongoPCCUserCommandIdempotencyRepository } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Repositories/MongoPCCUserCommandIdempotency.repository.ts';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserEvent.schema.ts';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserAccessProfile.schema.ts';
import { PCCRoleDefinitionSchema, PCCRoleDefinitionSchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCRoleDefinition.schema.ts';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencySchemaFactory } from '../src/Modules/PlatformControlCenter/Users/PCCUsers/Infrastructure/Schemas/PCCUserCommandIdempotency.schema.ts';

const uri = process.env.PCC_USERS_MONGO_URI;
if (!uri) {
  throw new Error('PCC_USERS_MONGO_URI is required; PCCUsers integration tests must never be silently skipped.');
}

const actor = (id, overrides = {}) => new ActorContext(
  UserId.create(id),
  AuthorityCeiling.create({
    maxRoleRank: 100,
    maxLevelRank: 40,
    scopes: [AccessScope.create('PLATFORM', '*')],
    mayProvisionUserAccessProfile: true,
    mayManageRoleDefinitions: true,
    mayAssignRoles: true,
    mayRevokeAccess: true,
    ...overrides,
  }),
  new Date(),
);

test('Role assignment and revocation commit profile state, idempotency receipts and reasoned outbox events atomically', async () => {
  const dbUri = new URL(uri);
  const baseName = dbUri.pathname.startsWith('/') ? dbUri.pathname.slice(1) : (dbUri.pathname || 'pccusers_test');
  dbUri.pathname = `/${baseName}_role_commands_${process.pid}_${Date.now()}`;
  const connection = await mongoose.createConnection(dbUri.toString(), {
    serverSelectionTimeoutMS: 10_000,
  }).asPromise();

  try {
    const Events = connection.model(PCCUserEventSchema.name, PCCUserEventSchemaFactory);
    const Profiles = connection.model(PCCUserAccessProfileSchema.name, PCCUserAccessProfileSchemaFactory);
    const Roles = connection.model(PCCRoleDefinitionSchema.name, PCCRoleDefinitionSchemaFactory);
    const Idempotency = connection.model(PCCUserCommandIdempotencySchema.name, PCCUserCommandIdempotencySchemaFactory);
    await Promise.all([Events.init(), Profiles.init(), Roles.init(), Idempotency.init()]);

    const committer = new MongoPCCUsersAggregateCommitter(Events);
    const profileRepository = new MongoUserAccessProfileRepository(Profiles, committer);
    const roleRepository = new MongoRoleDefinitionRepository(Roles, committer);
    const idempotencyRepository = new MongoPCCUserCommandIdempotencyRepository(Idempotency);

    const definitionActor = actor('definition-owner');
    const role = RoleDefinition.create({
      id: 'pcc.role.support',
      key: 'support',
      name: 'Support',
      kind: RoleKind.BUILT_IN,
      rank: 10,
      createdBy: 'definition-owner',
    }, definitionActor);
    await roleRepository.save(role, 0);

    const provisioner = actor('system-provisioner');
    const profile = UserAccessProfile.create('role-command-target', provisioner, 'ACTIVE');
    await profileRepository.save(profile, 0);

    const assign = new AssignUserRoleUseCase(profileRepository, roleRepository, idempotencyRepository);
    const assignCommand = {
      userId: 'role-command-target',
      roleId: role.id.getValue(),
      reason: 'Provide customer support coverage',
      actor: actor('access-owner', { mayAssignRoles: true }),
      idempotencyKey: 'mongo-role-assign-0001',
      expectedVersion: 1,
    };
    const assigned = await assign.execute(assignCommand);
    assert.equal(assigned.replayed, false);
    assert.equal(assigned.profile.version, 2);
    assert.equal(assigned.profile.roles.length, 1);

    const replayedAssignment = await assign.execute(assignCommand);
    assert.equal(replayedAssignment.replayed, true);
    assert.deepEqual(replayedAssignment.profile, assigned.profile);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_ACCESS_PROFILE', eventType: 'pcc.users.role-assigned' }), 1);
    const assignedEvent = await Events.findOne({ aggregateType: 'USER_ACCESS_PROFILE', eventType: 'pcc.users.role-assigned' }).lean().exec();
    assert.equal(assignedEvent.eventVersion, 2);
    assert.equal(assignedEvent.payload.reason, assignCommand.reason);

    const revoke = new RevokeUserRoleUseCase(profileRepository, idempotencyRepository);
    const revokeCommand = {
      userId: 'role-command-target',
      roleId: role.id.getValue(),
      reason: 'Support responsibilities ended',
      actor: actor('access-owner', { mayRevokeAccess: true }),
      idempotencyKey: 'mongo-role-revoke-0001',
      expectedVersion: 2,
    };
    const revoked = await revoke.execute(revokeCommand);
    assert.equal(revoked.replayed, false);
    assert.equal(revoked.profile.version, 3);
    assert.equal(revoked.profile.roles[0].status, 'REVOKED');

    const replayedRevocation = await revoke.execute(revokeCommand);
    assert.equal(replayedRevocation.replayed, true);
    assert.deepEqual(replayedRevocation.profile, revoked.profile);
    assert.equal(await Events.countDocuments({ aggregateType: 'USER_ACCESS_PROFILE', eventType: 'pcc.users.role-revoked' }), 1);
    const revokedEvent = await Events.findOne({ aggregateType: 'USER_ACCESS_PROFILE', eventType: 'pcc.users.role-revoked' }).lean().exec();
    assert.equal(revokedEvent.eventVersion, 2);
    assert.equal(revokedEvent.payload.reason, revokeCommand.reason);
    assert.equal(await Idempotency.countDocuments({ commandName: 'PCC_USER_ROLE_ASSIGN', idempotencyKey: assignCommand.idempotencyKey }), 1);
    assert.equal(await Idempotency.countDocuments({ commandName: 'PCC_USER_ROLE_REVOKE', idempotencyKey: revokeCommand.idempotencyKey }), 1);
    assert.equal(await Profiles.countDocuments({ userId: 'role-command-target', version: 3 }), 1);
  } finally {
    await connection.dropDatabase();
    await connection.close();
  }
});
