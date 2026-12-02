import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
    MasterProductSchema,
    MasterProductSchemaFactory,
} from './Infrastructure/Schemas/MasterProduct.schema.js';

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: MasterProductSchema.name, schema: MasterProductSchemaFactory },
        ]),
    ],
    exports: [MongooseModule],
})
export class EnterpriseProductModule {}
