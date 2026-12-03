import { Module } from '@nestjs/common';
import { MasterProductModule } from './MasterProduct/MasterProduct.module.js';
import { SellerModule } from './Seller/Seller.module.js';

/**
 * Composition root for product-centric commerce bounded contexts.
 * Contexts are registered here as their application contracts are implemented.
 */
@Module({
    imports: [MasterProductModule, SellerModule],
    controllers: [],
    providers: [],
    exports: [MasterProductModule, SellerModule],
})
export class EnterpriseProductSystemModule {}
