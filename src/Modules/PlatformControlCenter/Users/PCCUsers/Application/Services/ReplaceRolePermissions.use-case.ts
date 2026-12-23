import { PCCUserRoleDefinitionCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { AccessScope, ActorContext, PermissionCode, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError, PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';
import { PCCUserCommandIdempotencyRepository } from '../Ports/PCCUserCommandIdempotency.port.js';
import { createPCCUserCommandContext } from './PCCUserCommandContext.js';

export class ReplaceRolePermissionsUseCase {
  constructor(
    private readonly roles: PCCUserRoleDefinitionCommandRepository,
    private readonly catalog: PermissionCatalogValidator,
    private readonly idempotency: PCCUserCommandIdempotencyRepository,
  ) {}

  async execute(input: {
    roleId: string;
    permissionGrants?: readonly { permissionCode:string; scope:AccessScope }[];
    /** Legacy code-only input is accepted only to reject unsafe non-empty requests explicitly. */
    permissionCodes?: readonly string[];
    actor: ActorContext;
    idempotencyKey: string;
  }): Promise<void> {
    const roleId = RoleId.create(input.roleId);
    if(!input.permissionGrants?.length&&(input.permissionCodes?.length??0)>0)domainError('PCC_USERS_ROLE_PERMISSION_SCOPE_REQUIRED',PCCUsersErrorReason.INVALID_VALUE,'Role permissions must include an explicit Scope for every Permission.');
    const grants = (input.permissionGrants??[]).map(value=>({permissionCode:PermissionCode.create(value.permissionCode),scope:value.scope}));
    const codes = grants.map(grant=>grant.permissionCode);
    const context = createPCCUserCommandContext('PCC_ROLE_PERMISSIONS_REPLACE', input.idempotencyKey, {
      roleId: roleId.getValue(),
      permissionGrants: grants.map(grant=>({permissionCode:grant.permissionCode.getValue(),scope:{type:grant.scope.type,resource:grant.scope.resource,resourceId:grant.scope.resourceId}})).sort((a,b)=>a.permissionCode.localeCompare(b.permissionCode)||a.scope.resource.localeCompare(b.scope.resource)),
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });
    if (await this.idempotency.find(context)) return;

    const role = await this.roles.findById(roleId);
    if (!role) domainError('PCC_USERS_ROLE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'Role definition was not found.');
    for(const grant of grants)await this.catalog.assertAssignable(grant.permissionCode,grant.scope);
    const expectedVersion = role.version;
    role.replacePermissionGrants(grants.map(grant=>({permissionCode:grant.permissionCode.getValue(),scope:grant.scope})), input.actor);
    await this.roles.saveIdempotent(role, expectedVersion, context);
  }
}
