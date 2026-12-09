import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { AssignmentPeriod, ActorContext, RoleId, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

type PeriodInput = { startsAt?: Date | string; endsAt?: Date | string | null };

function toDate(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

/** Assigns a canonical Role to an existing PCC access profile. */
export class AssignUserRoleUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    userId: string;
    roleId: string;
    reason: string;
    actor: ActorContext;
    idempotencyKey: string;
    expectedVersion: number;
    period?: PeriodInput;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    const roleId = RoleId.create(input.roleId);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length > 500) {
      domainError('PCC_USERS_ROLE_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded Role assignment reason is required.');
    }
    const period = input.period
      ? AssignmentPeriod.create(
          input.period.startsAt !== undefined ? toDate(input.period.startsAt) : new Date(),
          input.period.endsAt !== undefined && input.period.endsAt !== null ? toDate(input.period.endsAt) : null,
        )
      : AssignmentPeriod.create();

    const context = createPCCUserCommandContext('PCC_USER_ROLE_ASSIGN', input.idempotencyKey, {
      userId: userId.getValue(),
      roleId: roleId.getValue(),
      reason,
      period: { startsAt: period.startsAt, endsAt: period.endsAt },
      expectedVersion: input.expectedVersion,
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });

    const receipt = await this.idempotency.find(context);
    if (receipt) {
      const stored = receipt.result.snapshot;
      if (!stored || typeof stored !== 'object') {
        domainError('PCC_USERS_IDEMPOTENCY_RECEIPT_INVALID', PCCUsersErrorReason.CONFLICT, 'Stored Role assignment result is invalid.');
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
    profile.assignRole(role, input.actor, reason, period);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    return {
      replayed: committed.replayed,
      profile: committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']>,
    };
  }
}
