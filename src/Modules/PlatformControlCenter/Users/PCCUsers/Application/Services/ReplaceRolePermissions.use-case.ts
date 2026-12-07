import { RoleDefinitionRepository } from '../../Domain/Repositories/PCCUsers.repository-ports.js';
import { PermissionCatalogValidator } from '../../Domain/Services/PCCUsers.domain-services.js';
import { ActorContext, PermissionCode, RoleId } from '../../Domain/ValueObjects/PCCUsers.value-objects.js';
import { domainError,PCCUsersErrorReason } from '../../Domain/Shared/DomainCore.js';

export class ReplaceRolePermissionsUseCase {
  constructor(private readonly roles:RoleDefinitionRepository,private readonly catalog:PermissionCatalogValidator){}
  async execute(input:{roleId:string;permissionCodes:readonly string[];actor:ActorContext}):Promise<void>{
    const role=await this.roles.findById(RoleId.create(input.roleId));
    if(!role)domainError('PCC_USERS_ROLE_NOT_FOUND',PCCUsersErrorReason.ASSIGNMENT_NOT_FOUND,'Role definition was not found.');
    const codes=input.permissionCodes.map(PermissionCode.create);
    await this.catalog.assertAllAssignable(codes);
    const expectedVersion=role.version;
    role.replacePermissions(codes.map(code=>code.getValue()),input.actor);
    await this.roles.save(role,expectedVersion);
  }
}
