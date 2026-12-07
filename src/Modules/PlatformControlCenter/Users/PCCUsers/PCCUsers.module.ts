import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PCCUsersService } from './Application/Services/PCCUsers.service.js';
import { PCCUserRegistrySchema, PCCUserRegistrySchemaFactory } from './Infrastructure/Schemas/PCCUserRegistry.schema.js';
import { PCCUserEventSchema, PCCUserEventSchemaFactory } from './Infrastructure/Schemas/PCCUserEvent.schema.js';
import { PCCStandardProfileSchema, PCCStandardProfileSchemaFactory } from './Infrastructure/Schemas/PCCStandardProfile.schema.js';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: PCCUserRegistrySchema.name, schema: PCCUserRegistrySchemaFactory },
            { name: PCCUserEventSchema.name, schema: PCCUserEventSchemaFactory },
            { name: PCCStandardProfileSchema.name, schema: PCCStandardProfileSchemaFactory },
        ]),
    ],
    providers: [PCCUsersService],
    exports: [PCCUsersService],
})
export class PCCUsersModule {}
