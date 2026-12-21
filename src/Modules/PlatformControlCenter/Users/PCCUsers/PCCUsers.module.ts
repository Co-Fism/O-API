
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PCCUsersService } from './Application/Services/PCCUsers.service.js';
import { PCC_USER_PROVISIONING_REPOSITORY } from './Application/Ports/PCCUserProvisioning.port.js';
import { MongoPCCUserProvisioningRepository } from './Infrastructure/Repositories/MongoPCCUserProvisioning.repository.js';
import { MongoPCCUsersAggregateCommitter } from './Infrastructure/Repositories/MongoPCCUsersAggregateCommitter.js';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from './Infrastructure/Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from './Infrastructure/Schemas/PCCUserEvent.schema.js';
import { PCCUserCommandIdempotencySchema, PCCUserCommandIdempotencySchemaFactory } from './Infrastructure/Schemas/PCCUserCommandIdempotency.schema.js';
import { PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY } from './Application/Ports/PCCUserCommandIdempotency.port.js';
import { MongoPCCUserCommandIdempotencyRepository } from './Infrastructure/Repositories/MongoPCCUserCommandIdempotency.repository.js';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileSchemaFactory } from './Infrastructure/Schemas/PCCUserAccessProfile.schema.js';
import { MongoUserAccessProfileRepository } from './Infrastructure/Repositories/MongoUserAccessProfile.repository.js';
import { PCC_USER_ACCESS_PROFILE_REPOSITORY, PCC_PERMISSION_CATALOG_REPOSITORY } from './Domain/Repositories/PCCUsers.repository-ports.js';
import { PCCPermissionCatalogSchema,PCCPermissionCatalogSchemaFactory } from './Infrastructure/Schemas/PCCPermissionCatalog.schema.js';
import { MongoPermissionCatalogRepository } from './Infrastructure/Repositories/MongoPermissionCatalog.repository.js';
import { GrantUserPermissionUseCase } from './Application/Services/GrantUserPermission.use-case.js';
import { ReplaceRolePermissionsUseCase } from './Application/Services/ReplaceRolePermissions.use-case.js';
import { CreateAccessPolicyUseCase } from './Application/Services/CreateAccessPolicy.use-case.js';
import { ChangeUserAccountControlStatusUseCase } from './Application/Services/ChangeUserAccountControlStatus.use-case.js';
import { GetUserAccountControlStatusHistoryUseCase } from './Application/Services/GetUserAccountControlStatusHistory.use-case.js';
import { PCC_USER_STATUS_HISTORY_REPOSITORY } from './Application/Ports/PCCUserStatusHistory.port.js';
import { MongoPCCUserStatusHistoryRepository } from './Infrastructure/Repositories/MongoPCCUserStatusHistory.repository.js';
import { PermissionCatalogValidator } from './Domain/Services/PCCUsers.domain-services.js';
import { PCCUserGroupSchema,PCCUserGroupSchemaFactory } from './Infrastructure/Schemas/PCCUserGroup.schema.js';
import { MongoUserGroupRepository } from './Infrastructure/Repositories/MongoUserGroup.repository.js';
import { PCC_USER_GROUP_REPOSITORY, PCC_ROLE_DEFINITION_REPOSITORY, PCC_LEVEL_DEFINITION_REPOSITORY, PCC_DELEGATION_GRANT_REPOSITORY, PCC_ACCESS_POLICY_REPOSITORY, PCC_ACCESS_CHANGE_REQUEST_REPOSITORY } from './Domain/Repositories/PCCUsers.repository-ports.js';
import { PCCDelegationSchema,PCCDelegationSchemaFactory } from './Infrastructure/Schemas/PCCDelegation.schema.js';
import { PCCAccessPolicySchema,PCCAccessPolicySchemaFactory } from './Infrastructure/Schemas/PCCAccessPolicy.schema.js';
import { PCCAccessChangeRequestSchema,PCCAccessChangeRequestSchemaFactory } from './Infrastructure/Schemas/PCCAccessChangeRequest.schema.js';
import { MongoDelegationGrantRepository } from './Infrastructure/Repositories/MongoDelegationGrant.repository.js';
import { MongoAccessPolicyRepository } from './Infrastructure/Repositories/MongoAccessPolicy.repository.js';
import { MongoAccessChangeRequestRepository } from './Infrastructure/Repositories/MongoAccessChangeRequest.repository.js';
import { PCCRoleDefinitionSchema,PCCRoleDefinitionSchemaFactory } from './Infrastructure/Schemas/PCCRoleDefinition.schema.js';
import { PCCLevelDefinitionSchema,PCCLevelDefinitionSchemaFactory } from './Infrastructure/Schemas/PCCLevelDefinition.schema.js';
import { MongoRoleDefinitionRepository } from './Infrastructure/Repositories/MongoRoleDefinition.repository.js';
import { MongoLevelDefinitionRepository } from './Infrastructure/Repositories/MongoLevelDefinition.repository.js';
import { NPCCStandardCatalogSeeder } from './Application/Services/NPCCStandardCatalogSeeder.js';
import { AssignUserRoleUseCase } from './Application/Services/AssignUserRole.use-case.js';
import { RevokeUserRoleUseCase } from './Application/Services/RevokeUserRole.use-case.js';
import { AssignUserLevelUseCase } from './Application/Services/AssignUserLevel.use-case.js';
import { RevokeUserLevelUseCase } from './Application/Services/RevokeUserLevel.use-case.js';
import { PCCActorContextFactory } from './Application/Services/PCCActorContextFactory.js';
import { ProvisionSellerAccessUseCase } from './Application/Services/ProvisionSellerAccess.use-case.js';

@Module({
  imports:[MongooseModule.forFeature([
    {name:PCCUserRegistrySchema.name,schema:PCCUserRegistrySchemaFactory},
    {name:PCCUserEventSchema.name,schema:PCCUserEventSchemaFactory},
    {name:PCCUserCommandIdempotencySchema.name,schema:PCCUserCommandIdempotencySchemaFactory},
    {name:PCCUserAccessProfileSchema.name,schema:PCCUserAccessProfileSchemaFactory},
    {name:PCCPermissionCatalogSchema.name,schema:PCCPermissionCatalogSchemaFactory},
    {name:PCCUserGroupSchema.name,schema:PCCUserGroupSchemaFactory},
    {name:PCCRoleDefinitionSchema.name,schema:PCCRoleDefinitionSchemaFactory},
    {name:PCCLevelDefinitionSchema.name,schema:PCCLevelDefinitionSchemaFactory},
    {name:PCCDelegationSchema.name,schema:PCCDelegationSchemaFactory},
    {name:PCCAccessPolicySchema.name,schema:PCCAccessPolicySchemaFactory},
    {name:PCCAccessChangeRequestSchema.name,schema:PCCAccessChangeRequestSchemaFactory},
  ])],
  providers:[
    MongoPCCUsersAggregateCommitter,
    MongoPCCUserStatusHistoryRepository,
    {provide:PCC_USER_STATUS_HISTORY_REPOSITORY,useExisting:MongoPCCUserStatusHistoryRepository},
    {provide:GetUserAccountControlStatusHistoryUseCase,useFactory:(history:MongoPCCUserStatusHistoryRepository)=>new GetUserAccountControlStatusHistoryUseCase(history),inject:[PCC_USER_STATUS_HISTORY_REPOSITORY]},
    {provide:PCC_USER_PROVISIONING_REPOSITORY,useClass:MongoPCCUserProvisioningRepository},
    MongoPCCUserCommandIdempotencyRepository,
    {provide:PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY,useExisting:MongoPCCUserCommandIdempotencyRepository},
    MongoUserAccessProfileRepository,
    {provide:PCC_USER_ACCESS_PROFILE_REPOSITORY,useExisting:MongoUserAccessProfileRepository},
    MongoPermissionCatalogRepository,
    {provide:PCC_PERMISSION_CATALOG_REPOSITORY,useExisting:MongoPermissionCatalogRepository},
    MongoUserGroupRepository,
    {provide:PCC_USER_GROUP_REPOSITORY,useExisting:MongoUserGroupRepository},
    MongoRoleDefinitionRepository,
    {provide:PCC_ROLE_DEFINITION_REPOSITORY,useExisting:MongoRoleDefinitionRepository},
    MongoLevelDefinitionRepository,
    {provide:PCC_LEVEL_DEFINITION_REPOSITORY,useExisting:MongoLevelDefinitionRepository},
    {provide:NPCCStandardCatalogSeeder,useFactory:(roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository)=>new NPCCStandardCatalogSeeder(roles,levels),inject:[PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY]},
    {provide:AssignUserRoleUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new AssignUserRoleUseCase(profiles,roles,levels,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:RevokeUserRoleUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new RevokeUserRoleUseCase(profiles,roles,levels,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:AssignUserLevelUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new AssignUserLevelUseCase(profiles,roles,levels,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:RevokeUserLevelUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new RevokeUserLevelUseCase(profiles,roles,levels,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    MongoDelegationGrantRepository,
    {provide:PCC_DELEGATION_GRANT_REPOSITORY,useExisting:MongoDelegationGrantRepository},
    MongoAccessPolicyRepository,
    {provide:PCC_ACCESS_POLICY_REPOSITORY,useExisting:MongoAccessPolicyRepository},
    MongoAccessChangeRequestRepository,
    {provide:PCC_ACCESS_CHANGE_REQUEST_REPOSITORY,useExisting:MongoAccessChangeRequestRepository},
    {provide:GrantUserPermissionUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,catalog:MongoPermissionCatalogRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new GrantUserPermissionUseCase(profiles,new PermissionCatalogValidator(catalog),idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_PERMISSION_CATALOG_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:ReplaceRolePermissionsUseCase,useFactory:(roles:MongoRoleDefinitionRepository,catalog:MongoPermissionCatalogRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new ReplaceRolePermissionsUseCase(roles,new PermissionCatalogValidator(catalog),idempotency),inject:[PCC_ROLE_DEFINITION_REPOSITORY,PCC_PERMISSION_CATALOG_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:CreateAccessPolicyUseCase,useFactory:(policies:MongoAccessPolicyRepository,catalog:MongoPermissionCatalogRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new CreateAccessPolicyUseCase(policies,new PermissionCatalogValidator(catalog),idempotency),inject:[PCC_ACCESS_POLICY_REPOSITORY,PCC_PERMISSION_CATALOG_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:ChangeUserAccountControlStatusUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new ChangeUserAccountControlStatusUseCase(profiles,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:ProvisionSellerAccessUseCase,useFactory:(profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,idempotency:MongoPCCUserCommandIdempotencyRepository)=>new ProvisionSellerAccessUseCase(profiles,roles,levels,idempotency),inject:[PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_USER_COMMAND_IDEMPOTENCY_REPOSITORY]},
    {provide:PCCActorContextFactory,useFactory:(provisioning:MongoPCCUserProvisioningRepository,profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,permissions:MongoPermissionCatalogRepository)=>new PCCActorContextFactory(provisioning,profiles,roles,levels,permissions),inject:[PCC_USER_PROVISIONING_REPOSITORY,PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_PERMISSION_CATALOG_REPOSITORY]},
    {provide:PCCUsersService,useFactory:(provisioning:MongoPCCUserProvisioningRepository,profiles:MongoUserAccessProfileRepository,roles:MongoRoleDefinitionRepository,levels:MongoLevelDefinitionRepository,sellerProvisioner:ProvisionSellerAccessUseCase,assignRole:AssignUserRoleUseCase,assignLevel:AssignUserLevelUseCase)=>new PCCUsersService(provisioning,profiles,roles,levels,sellerProvisioner,assignRole,assignLevel),inject:[PCC_USER_PROVISIONING_REPOSITORY,PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,ProvisionSellerAccessUseCase,AssignUserRoleUseCase,AssignUserLevelUseCase]},
  ],
  exports:[PCCActorContextFactory,PCCUsersService,NPCCStandardCatalogSeeder,PCC_USER_ACCESS_PROFILE_REPOSITORY,PCC_PERMISSION_CATALOG_REPOSITORY,PCC_USER_GROUP_REPOSITORY,PCC_ROLE_DEFINITION_REPOSITORY,PCC_LEVEL_DEFINITION_REPOSITORY,PCC_DELEGATION_GRANT_REPOSITORY,PCC_ACCESS_POLICY_REPOSITORY,PCC_ACCESS_CHANGE_REQUEST_REPOSITORY,GrantUserPermissionUseCase,ReplaceRolePermissionsUseCase,CreateAccessPolicyUseCase,ChangeUserAccountControlStatusUseCase,GetUserAccountControlStatusHistoryUseCase,AssignUserRoleUseCase,RevokeUserRoleUseCase,AssignUserLevelUseCase,RevokeUserLevelUseCase],
})
export class PCCUsersModule {}
