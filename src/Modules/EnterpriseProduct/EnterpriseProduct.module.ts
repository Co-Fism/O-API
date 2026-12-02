import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MasterProductApplicationService } from './Application/Services/MasterProduct.application.service.js';
import { MasterProductRepository } from './Infrastructure/Repositories/MasterProduct.repository.impl.js';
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
    providers: [
        MasterProductApplicationService,
        {
            provide: 'IMasterProductRepository',
            useClass: MasterProductRepository,
        },
    ],
    exports: [MasterProductApplicationService, 'IMasterProductRepository', MongooseModule],
})
export class EnterpriseProductModule {}
