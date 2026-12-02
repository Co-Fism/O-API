import { Module } from '@nestjs/common';
import { MasterProductModule } from './MasterProduct/MasterProduct.module.js';

/**
 * Composition root for product-centric commerce bounded contexts.
 * Contexts are registered here as their application contracts are implemented.
 */
@Module({
    imports: [MasterProductModule],
    controllers: [],
    providers: [],
    exports: [MasterProductModule],
})
export class EnterpriseProductSystemModule {}
