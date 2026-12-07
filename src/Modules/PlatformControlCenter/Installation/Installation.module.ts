
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PCCStandardProfileSchema,PCCStandardProfileSchemaFactory } from './Infrastructure/Schemas/PCCStandardProfile.schema.js';
@Module({imports:[MongooseModule.forFeature([{name:PCCStandardProfileSchema.name,schema:PCCStandardProfileSchemaFactory}])]})
export class PCCInstallationModule {}
