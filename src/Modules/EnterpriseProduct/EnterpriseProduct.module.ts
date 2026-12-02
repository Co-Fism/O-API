import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { MasterProductController } from './Application/Controllers/MasterProduct.controller.js';
import { MasterProductTagController } from './Application/Controllers/MasterProductTag.controller.js';
import { MasterProductApplicationService } from './Application/Services/MasterProduct.application.service.js';
import { MasterProductTagApplicationService } from './Application/Services/MasterProductTag.application.service.js';
import { MasterProductRepository } from './Infrastructure/Repositories/MasterProduct.repository.impl.js';
import { MasterProductTagRepository } from './Infrastructure/Repositories/MasterProductTag.repository.impl.js';
import {
    MasterProductSchema,
    MasterProductSchemaFactory,
} from './Infrastructure/Schemas/MasterProduct.schema.js';
import {
    MasterProductTagSchema,
    MasterProductTagSchemaFactory,
} from './Infrastructure/Schemas/MasterProductTag.schema.js';

@Module({
    imports: [
        AuthSharedModule,
        MongooseModule.forFeature([
            { name: MasterProductSchema.name, schema: MasterProductSchemaFactory },
            { name: MasterProductTagSchema.name, schema: MasterProductTagSchemaFactory },
        ]),
    ],
    controllers: [MasterProductController, MasterProductTagController],
    providers: [
        MasterProductApplicationService,
        MasterProductTagApplicationService,
        {
            provide: 'IMasterProductRepository',
            useClass: MasterProductRepository,
        },
        {
            provide: 'IMasterProductTagRepository',
            useClass: MasterProductTagRepository,
        },
    ],
    exports: [
        MasterProductApplicationService,
        MasterProductTagApplicationService,
        'IMasterProductRepository',
        MongooseModule,
    ],
})
export class EnterpriseProductModule {}
