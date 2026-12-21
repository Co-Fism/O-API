import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { LevelDefinitionRepository, RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { AssignmentPeriod, ActorContext, RoleId, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';
import { assertTargetAuthorityHierarchy } from './PCCUserTargetAuthority.js';

type PeriodInput = { startsAt?: Date | string; endsAt?: Date | string | null };

function toDate(value: Date | string): Date {
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

/** Assigns a canonical Role to an existing PCC access profile. */
export class AssignUserRoleUseCase {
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
    period?: PeriodInput;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    const roleId = RoleId.create(input.roleId);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length < 3 || reason.length > 500) {
      domainError('PCC_USERS_ROLE_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded Role assignment reason is required.');
    }
    let period: AssignmentPeriod;
    let periodFingerprint: Record<string, unknown>;
    if (input.period) {
      if (input.period.startsAt === undefined) {
        domainError('PCC_USERS_PERIOD_START_REQUIRED', PCCUsersErrorReason.INVALID_VALUE, 'An explicit assignment start is required when a period is supplied.');
      }
      period = AssignmentPeriod.create(
        toDate(input.period.startsAt),
        input.period.endsAt !== undefined && input.period.endsAt !== null ? toDate(input.period.endsAt) : null,
      );
      periodFingerprint = { startsAt: period.startsAt, endsAt: period.endsAt };
    } else {
      period = AssignmentPeriod.create();
      // The default start is generated at execution time; fingerprint the caller's
      // intent rather than a new timestamp so an identical retry replays safely.
      periodFingerprint = { kind: 'IMMEDIATE' };
    }

    const context = createPCCUserCommandContext('PCC_USER_ROLE_ASSIGN', input.idempotencyKey, {
      userId: userId.getValue(),
      roleId: roleId.getValue(),
      reason,
      period: periodFingerprint,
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
    await assertTargetAuthorityHierarchy(input.actor, profile, this.roles, this.levels);
    profile.assignRole(role, input.actor, reason, period);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    return {
      replayed: committed.replayed,
      profile: committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']>,
    };
  }
}
