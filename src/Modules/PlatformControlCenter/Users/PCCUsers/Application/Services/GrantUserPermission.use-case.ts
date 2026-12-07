import { UserAccessProfileRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { AccessScope, ActorContext, AssignmentPeriod, PermissionCode, UserId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { Clock, SystemClock } from '../../Domain/Shared/Clock.js';

/** Trusted-catalog validation is mandatory before a permission can be persisted. */
export class GrantUserPermissionUseCase {
  constructor(
    private readonly profiles:UserAccessProfileRepository,
    private readonly catalog:PermissionCatalogValidator,
    private readonly clock:Clock=new SystemClock(),
  ) {}
  async execute(input:{userId:string;permissionCode:string;scope:AccessScope;actor:ActorContext;period?:AssignmentPeriod}):Promise<void> {
    const userId=UserId.create(input.userId);
    const code=PermissionCode.create(input.permissionCode);
    const profile=await this.profiles.findByUserId(userId);
    if(!profile)domainError('PCC_USERS_PROFILE_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'User access profile was not found.');
    await this.catalog.assertAssignable(code);
    const expectedVersion=profile.version;
    profile.grantPermission(code,input.scope,input.actor,input.period??AssignmentPeriod.create(this.clock.now()));
    await this.profiles.save(profile,expectedVersion);
  }
}
