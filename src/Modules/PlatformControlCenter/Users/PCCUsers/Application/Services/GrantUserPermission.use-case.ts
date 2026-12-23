import { PCCUserAccessProfileCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { AccessScope, ActorContext, AssignmentPeriod, PermissionCode, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { Clock, SystemClock } from '../../Domain/Shared/Clock.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

/** Trusted-catalog validation and durable command idempotency precede persistence. */
export class GrantUserPermissionUseCase {
  constructor(
    private readonly profiles: PCCUserAccessProfileCommandRepository,
    private readonly catalog: PermissionCatalogValidator,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  async execute(input: {
    userId: string;
    permissionCode: string;
    scope: AccessScope;
    actor: ActorContext;
    idempotencyKey: string;
    period?: AssignmentPeriod;
  }): Promise<void> {
    const userId = UserId.create(input.userId);
    const code = PermissionCode.create(input.permissionCode);
    const periodFingerprint = input.period
      ? { startsAt: input.period.startsAt, endsAt: input.period.endsAt }
      : null;
    const context = createPCCUserCommandContext('PCC_USER_PERMISSION_GRANT', input.idempotencyKey, {
      userId: userId.getValue(),
      permissionCode: code.getValue(),
      scope: { type: input.scope.type, resource: input.scope.resource, resourceId: input.scope.resourceId },
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
      period: periodFingerprint,
    });

    if (await this.idempotency.find(context)) return;

    const profile = await this.profiles.findByUserId(userId);
    if (!profile) domainError('PCC_USERS_PROFILE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'User access profile was not found.');
    await this.catalog.assertAssignable(code,input.scope);
    const expectedVersion = profile.version;
    profile.grantPermission(code, input.scope, input.actor, input.period ?? AssignmentPeriod.create(this.clock.now()));
    await this.profiles.saveIdempotent(profile, expectedVersion, context);
  }
}
