import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { ActorContext, RoleId, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { LevelDefinitionRepository, RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';
import { assertTargetAuthorityHierarchy } from './PCCUserTargetAuthority.js';

/** Revokes a Role and all dependent Level assignments in one profile/outbox transaction. */
export class RevokeUserRoleUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    userId: string;
    roleId: string;
    reason: string;
    actor: ActorContext;
    idempotencyKey: string;
    expectedVersion: number;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    const roleId = RoleId.create(input.roleId);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length > 500) {
      domainError('PCC_USERS_ROLE_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded Role revocation reason is required.');
    }
    const context = createPCCUserCommandContext('PCC_USER_ROLE_REVOKE', input.idempotencyKey, {
      userId: userId.getValue(),
      roleId: roleId.getValue(),
      reason,
      expectedVersion: input.expectedVersion,
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });

    const receipt = await this.idempotency.find(context);
    if (receipt) {
      const stored = receipt.result.snapshot;
      if (!stored || typeof stored !== 'object') {
        domainError('PCC_USERS_IDEMPOTENCY_RECEIPT_INVALID', PCCUsersErrorReason.CONFLICT, 'Stored Role revocation result is invalid.');
      }
      return { replayed: true, profile: stored as ReturnType<UserAccessProfile['toSnapshot']> };
    }

    const [profile, role] = await Promise.all([
      this.profiles.findByUserId(userId),
      this.roles.findById(roleId),
    ]);
    if (!profile) {
      domainError('PCC_USERS_PROFILE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'User access profile was not found.');
    }
    if (!role) {
      domainError('PCC_USERS_ROLE_DEFINITION_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'Role definition was not found.');
    }
    if (profile.version !== input.expectedVersion) {
      domainError('PCC_USERS_CONCURRENCY_CONFLICT', PCCUsersErrorReason.CONFLICT, 'User access profile version does not match the command expectation.');
    }

    const expectedVersion = profile.version;
    await assertTargetAuthorityHierarchy(input.actor, profile, this.roles, this.levels);
    profile.revokeRole(role, input.actor, reason);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    return {
      replayed: committed.replayed,
      profile: committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']>,
    };
  }
}
