import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { ActorContext, LevelId, RoleId, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

/** Revokes one Role-owned Level assignment with an idempotent profile/outbox commit. */
export class RevokeUserLevelUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    userId: string; roleId: string; levelId: string; reason: string;
    actor: ActorContext; idempotencyKey: string; expectedVersion: number;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    const roleId = RoleId.create(input.roleId);
    const levelId = LevelId.create(input.levelId);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length < 3 || reason.length > 500) {
      domainError('PCC_USERS_LEVEL_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded Level revocation reason is required.');
    }
    const context = createPCCUserCommandContext('PCC_USER_LEVEL_REVOKE', input.idempotencyKey, {
      userId: userId.getValue(), roleId: roleId.getValue(), levelId: levelId.getValue(),
      reason, expectedVersion: input.expectedVersion,
      actorId: input.actor.actorId.getValue(), authority: input.actor.authority.toSnapshot(),
    });
    const receipt = await this.idempotency.find(context);
    if (receipt) {
      const stored = receipt.result.snapshot;
      if (!stored || typeof stored !== 'object') domainError('PCC_USERS_IDEMPOTENCY_RECEIPT_INVALID', PCCUsersErrorReason.CONFLICT, 'Stored Level revocation result is invalid.');
      return { replayed: true, profile: stored as ReturnType<UserAccessProfile['toSnapshot']> };
    }
    const profile = await this.profiles.findByUserId(userId);
    if (!profile) domainError('PCC_USERS_PROFILE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'User access profile was not found.');
    if (profile.version !== input.expectedVersion) domainError('PCC_USERS_CONCURRENCY_CONFLICT', PCCUsersErrorReason.CONFLICT, 'User access profile version does not match the command expectation.');
    const expectedVersion = profile.version;
    profile.revokeLevel(roleId, levelId, input.actor, reason);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    return { replayed: committed.replayed, profile: committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']> };
  }
}
