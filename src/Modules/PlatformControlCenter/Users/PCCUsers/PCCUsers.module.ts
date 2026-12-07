
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PCCUsersService } from './Application/Services/PCCUsers.service.js';
import { PCC_USER_PROVISIONING_REPOSITORY } from './Application/Ports/PCCUserProvisioning.port.js';
import { MongoPCCUserProvisioningRepository } from './Infrastructure/Repositories/MongoPCCUserProvisioning.repository.js';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from './Infrastructure/Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from './Infrastructure/Schemas/PCCUserEvent.schema.js';
import { PCCUserAccessProfileSchema, PCCUserAccessProfileSchemaFactory } from './Infrastructure/Schemas/PCCUserAccessProfile.schema.js';
import { MongoUserAccessProfileRepository } from './Infrastructure/Repositories/MongoUserAccessProfile.repository.js';
import { PCC_USER_ACCESS_PROFILE_REPOSITORY } from './Domain/Repositories/PCCUsers.repository-ports.js';

@Module({
  imports:[MongooseModule.forFeature([
    {name:PCCUserRegistrySchema.name,schema:PCCUserRegistrySchemaFactory},
    {name:PCCUserEventSchema.name,schema:PCCUserEventSchemaFactory},
    {name:PCCUserAccessProfileSchema.name,schema:PCCUserAccessProfileSchemaFactory},
  ])],
  providers:[
    {provide:PCC_USER_PROVISIONING_REPOSITORY,useClass:MongoPCCUserProvisioningRepository},
    MongoUserAccessProfileRepository,
    {provide:PCC_USER_ACCESS_PROFILE_REPOSITORY,useExisting:MongoUserAccessProfileRepository},
    {provide:PCCUsersService,useFactory:(repository:MongoPCCUserProvisioningRepository)=>new PCCUsersService(repository),inject:[PCC_USER_PROVISIONING_REPOSITORY]},
  ],
  exports:[PCCUsersService,PCC_USER_ACCESS_PROFILE_REPOSITORY],
})
export class PCCUsersModule {}
