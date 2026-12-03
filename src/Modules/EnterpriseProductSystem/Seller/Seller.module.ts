import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthSharedModule } from '../../../Shared/AuthShared.module.js';
import { SellerController } from './Application/Controllers/Seller.controller.js';
import { SellerProductsController } from './Application/Controllers/SellerProducts.controller.js';
import { SellerApplicationService } from './Application/Services/Seller.application.service.js';
import { SellerProductsApplicationService } from './Application/Services/SellerProducts.application.service.js';
import { SellerRepository } from './Infrastructure/Repositories/Seller.repository.impl.js';
import {
  SellerProductLinkSchema,
  SellerProductLinkSchemaFactory,
} from './Infrastructure/Schemas/SellerProductLink.schema.js';
import {
  SellerSchema,
  SellerSchemaFactory,
} from './Infrastructure/Schemas/Seller.schema.js';

@Module({
  imports: [
    AuthSharedModule,
    MongooseModule.forFeature([
      {
        name: SellerSchema.name,
        schema: SellerSchemaFactory,
      },
      {
        name: SellerProductLinkSchema.name,
        schema: SellerProductLinkSchemaFactory,
      },
    ]),
  ],
  controllers: [
    SellerController,
    SellerProductsController,
  ],
  providers: [
    SellerApplicationService,
    SellerProductsApplicationService,
    {
      provide: 'ISellerRepository',
      useClass: SellerRepository,
    },
  ],
  exports: [
    SellerApplicationService,
    'ISellerRepository',
  ],
})
export class SellerModule {}
