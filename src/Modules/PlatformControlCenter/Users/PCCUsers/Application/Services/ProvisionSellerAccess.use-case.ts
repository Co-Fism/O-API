import { UserAccessProfile } from '../../Domain/Entities/PCCUsers.entities.js';
import { RoleDefinitionRepository, LevelDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { ActorContext, AssignmentPeriod, RoleId, LevelId, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

/** Seller-only lifecycle command; generic Role assignment deliberately cannot grant SELLER. */
export class ProvisionSellerAccessUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly roles: RoleDefinitionRepository,
    private readonly levels: LevelDefinitionRepository,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    userId: string;
    applicationId: string;
    approvedBy: string;
    reason: string;
    actor: ActorContext;
    idempotencyKey: string;
    expectedVersion: number;
  }): Promise<{ replayed: boolean; profile: ReturnType<UserAccessProfile['toSnapshot']> }> {
    const userId = UserId.create(input.userId);
    if (!/^[a-f0-9]{24}$/i.test(input.applicationId) || !input.approvedBy?.trim()) {
      domainError('PCC_USERS_SELLER_APPROVAL_EVIDENCE_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'Seller application approval evidence is invalid.');
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 1) {
      domainError('PCC_USERS_EXPECTED_VERSION_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A positive expected aggregate version is required.');
    }
    if (input.actor.actorId.getValue() !== 'system:seller-application'
      || input.actor.approvalContextId !== input.applicationId
      || !input.actor.authority.hasCapability('mayProvisionSellerRole')) {
      domainError('PCC_USERS_SELLER_PROVISIONING_ACTOR_INVALID', PCCUsersErrorReason.INSUFFICIENT_DELEGATION, 'Seller provisioning requires the internal approved-application lifecycle actor.');
    }
    const reason = input.reason?.trim();
    if (!reason || reason.length < 3 || reason.length > 500) {
      domainError('PCC_USERS_SELLER_REASON_INVALID', PCCUsersErrorReason.INVALID_VALUE, 'A bounded Seller provisioning reason is required.');
    }
    const context = createPCCUserCommandContext('PCC_USER_SELLER_LIFECYCLE_PROVISION', input.idempotencyKey, {
      userId: userId.getValue(), applicationId: input.applicationId, approvedBy: input.approvedBy,
      reason, expectedVersion: input.expectedVersion, actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });
    const receipt = await this.idempotency.find(context);
    if (receipt) {
      const stored = receipt.result.snapshot;
      if (!stored || typeof stored !== 'object') domainError('PCC_USERS_IDEMPOTENCY_RECEIPT_INVALID', PCCUsersErrorReason.CONFLICT, 'Stored Seller provisioning result is invalid.');
      return { replayed: true, profile: stored as ReturnType<UserAccessProfile['toSnapshot']> };
    }
    const [profile, role, level] = await Promise.all([
      this.profiles.findByUserId(userId),
      this.roles.findById(RoleId.create('pcc.role.seller')),
      this.levels.findById(LevelId.create('pcc.level.seller.new')),
    ]);
    if (!profile) domainError('PCC_USERS_PROFILE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'Seller applicant PCC access profile was not found.');
    if (!role || !level) domainError('PCC_USERS_SELLER_CATALOG_NOT_READY', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'Canonical Seller Role/Level catalog is not seeded.');
    if (profile.version !== input.expectedVersion) domainError('PCC_USERS_CONCURRENCY_CONFLICT', PCCUsersErrorReason.CONFLICT, 'Seller applicant PCC profile changed concurrently.');
    const expectedVersion = profile.version;
    const period = AssignmentPeriod.create();
    profile.assignSellerRoleFromApprovedApplication(role, level, input.actor, reason, period);
    const committed = await this.profiles.saveIdempotent(profile, expectedVersion, context);
    return { replayed: committed.replayed, profile: committed.result.snapshot as ReturnType<UserAccessProfile['toSnapshot']> };
  }
}
