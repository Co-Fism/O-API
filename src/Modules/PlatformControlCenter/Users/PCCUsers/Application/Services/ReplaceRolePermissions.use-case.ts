import { PCCUserRoleDefinitionCommandRepository } from '../Ports/PCCUserCommandRepositories.port.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { ActorContext, PermissionCode, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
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
    permissionCodes: readonly string[];
    actor: ActorContext;
    idempotencyKey: string;
  }): Promise<void> {
    const roleId = RoleId.create(input.roleId);
    const codes = input.permissionCodes.map(value => PermissionCode.create(value));
    const context = createPCCUserCommandContext('PCC_ROLE_PERMISSIONS_REPLACE', input.idempotencyKey, {
      roleId: roleId.getValue(),
      permissionCodes: codes.map(code => code.getValue()).sort(),
      actorId: input.actor.actorId.getValue(),
      authority: input.actor.authority.toSnapshot(),
    });
    if (await this.idempotency.find(context)) return;

    const role = await this.roles.findById(roleId);
    if (!role) domainError('PCC_USERS_ROLE_NOT_FOUND', PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND, 'Role definition was not found.');
    await this.catalog.assertAllAssignable(codes);
    const expectedVersion = role.version;
    role.replacePermissions(codes.map(code => code.getValue()), input.actor);
    await this.roles.saveIdempotent(role, expectedVersion, context);
  }
}
