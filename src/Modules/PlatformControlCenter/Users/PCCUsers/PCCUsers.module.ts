
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PCCUsersService } from './Application/Services/PCCUsers.service.js';
import { PCC_USER_PROVISIONING_REPOSITORY } from './Application/Ports/PCCUserProvisioning.port.js';
import { MongoPCCUserProvisioningRepository } from './Infrastructure/Repositories/MongoPCCUserProvisioning.repository.js';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from './Infrastructure/Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from './Infrastructure/Schemas/PCCUserEvent.schema.js';

@Module({
  imports:[MongooseModule.forFeature([
    {name:PCCUserRegistrySchema.name,schema:PCCUserRegistrySchemaFactory},
    {name:PCCUserEventSchema.name,schema:PCCUserEventSchemaFactory},
  ])],
  providers:[
    {provide:PCC_USER_PROVISIONING_REPOSITORY,useClass:MongoPCCUserProvisioningRepository},
    {provide:PCCUsersService,useFactory:(repository:MongoPCCUserProvisioningRepository)=>new PCCUsersService(repository),inject:[PCC_USER_PROVISIONING_REPOSITORY]},
  ],
  exports:[PCCUsersService],
})
export class PCCUsersModule {}
