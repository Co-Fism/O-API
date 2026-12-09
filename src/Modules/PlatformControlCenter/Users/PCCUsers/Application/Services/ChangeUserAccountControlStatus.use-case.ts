import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { AccountControlStatus } from '../../Domain/Enums/PCCUsers.enums.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { ActorContext, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

/** Changes only PCCUsers account-control state; User/Auth remains identity owner. */
export class ChangeUserAccountControlStatusUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    userId: string;
    status: AccountControlStatus;
    reason: string;
    actor: ActorContext;
    idempotencyKey: string;
    expectedVersion: number;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length > 500) {
      domainError('PCC_USERS_STATUS_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded status-change reason is required.');
    }
    const context = createPCCUserCommandContext('PCC_USER_ACCOUNT_CONTROL_STATUS_CHANGE', input.idempotencyKey, {
      userId: userId.getValue(),
      status: input.status,
      reason,
      expectedVersion: input.expectedVersion,
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });

    const receipt = await this.idempotency.find(context);
    if (receipt) {
      const stored = receipt.result.snapshot;
      if (!stored || typeof stored !== 'object') {
        domainError('PCC_USERS_IDEMPOTENCY_RECEIPT_INVALID', PCCUsersErrorReason.CONFLICT, 'Stored account-status command result is invalid.');
      }
      return { replayed: true, profile: stored as ReturnType<UserAccessProfile['toSnapshot']> };
    }

    const profile = await this.profiles.findByUserId(userId);
    if (!profile) {
      domainError('PCC_USERS_PROFILE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'User access profile was not found.');
    }
    if (profile.version !== input.expectedVersion) {
      domainError('PCC_USERS_CONCURRENCY_CONFLICT', PCCUsersErrorReason.CONFLICT, 'User access profile version does not match the command expectation.');
    }
    const expectedVersion = profile.version;
    profile.changeStatus(input.status, input.actor, reason);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    const snapshot = committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']>;
    return { replayed: committed.replayed, profile: snapshot };
  }
}
