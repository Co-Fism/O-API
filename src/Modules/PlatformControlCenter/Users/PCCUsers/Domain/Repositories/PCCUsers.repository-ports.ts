import { PCCUserCommandContext, PCCUserCommandCommitResult } from '../../Application/Ports/PCCUserCommandIdempotency.port.js';

import { UserAccessProfile, RoleDefinition, LevelDefinition, PermissionDefinition, DelegationGrant, AccessPolicy, AccessChangeRequest } from '../Entities/PCCUsers.entities.js';
import { UserId, RoleId, LevelId, PermissionCode } from '../ValueObjects/PCCUsers.value-objects.js';

export interface UserAccessProfileRepository {
  findByUserId(id:UserId):Promise<UserAccessProfile|null>;
  save(profile:UserAccessProfile,expectedVersion?:number,idempotency?:PCCUserCommandContext):Promise<void|PCCUserCommandCommitResult>;
}
export const PCC_ROLE_DEFINITION_REPOSITORY=Symbol('PCC_ROLE_DEFINITION_REPOSITORY');
export const PCC_LEVEL_DEFINITION_REPOSITORY=Symbol('PCC_LEVEL_DEFINITION_REPOSITORY');

export interface RoleDefinitionRepository {
  findById(id:RoleId):Promise<RoleDefinition|null>;
  findByKey(key:string):Promise<RoleDefinition|null>;
  listActive():Promise<readonly RoleDefinition[]>;
  save(role:RoleDefinition,expectedVersion?:number,idempotency?:PCCUserCommandContext):Promise<void|PCCUserCommandCommitResult>;
}
export interface LevelDefinitionRepository {
  findById(id:LevelId):Promise<LevelDefinition|null>;
  findByKey(key:string):Promise<LevelDefinition|null>;
  listActive():Promise<readonly LevelDefinition[]>;
  save(level:LevelDefinition,expectedVersion?:number):Promise<void>;
}
export const PCC_PERMISSION_CATALOG_REPOSITORY=Symbol('PCC_PERMISSION_CATALOG_REPOSITORY');
export interface PermissionCatalogRepository {
  findByCode(code:PermissionCode):Promise<PermissionDefinition|null>;
  findActive(code:string):Promise<{code:string;delegable:boolean;risk:string}|null>;
  listActive():Promise<readonly PermissionDefinition[]>;
  save(definition:PermissionDefinition,expectedVersion?:number):Promise<void>;
}
export const PCC_DELEGATION_GRANT_REPOSITORY=Symbol('PCC_DELEGATION_GRANT_REPOSITORY');
export const PCC_ACCESS_POLICY_REPOSITORY=Symbol('PCC_ACCESS_POLICY_REPOSITORY');
export const PCC_ACCESS_CHANGE_REQUEST_REPOSITORY=Symbol('PCC_ACCESS_CHANGE_REQUEST_REPOSITORY');

export interface DelegationGrantRepository {
  findById(id:string):Promise<DelegationGrant|null>;
  findActiveForGrantee(userId:UserId,at?:Date):Promise<readonly DelegationGrant[]>;
  save(grant:DelegationGrant,expectedVersion?:number):Promise<void>;
}
export interface AccessPolicyRepository {
  findById(id:string):Promise<AccessPolicy|null>;
  findActive():Promise<readonly AccessPolicy[]>;
  save(policy:AccessPolicy,expectedVersion?:number,idempotency?:PCCUserCommandContext):Promise<void|PCCUserCommandCommitResult>;
}
export interface AccessChangeRequestRepository {
  findById(id:string):Promise<AccessChangeRequest|null>;
  save(request:AccessChangeRequest,expectedVersion?:number):Promise<void>;
}

export const PCC_USER_ACCESS_PROFILE_REPOSITORY=Symbol('PCC_USER_ACCESS_PROFILE_REPOSITORY');

export const PCC_USER_GROUP_REPOSITORY=Symbol('PCC_USER_GROUP_REPOSITORY');

export interface UserGroupRepository {
  findById(id:string):Promise<import('../Entities/UserGroup.entity.js').UserGroup|null>;
  save(group:import('../Entities/UserGroup.entity.js').UserGroup,expectedVersion?:number):Promise<void>;
}
