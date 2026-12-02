import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ReviewController } from './Application/Controllers/Review.controller.js';
import { ReviewService } from './Application/Services/Review.service.js';
import { ReviewSchema, ReviewSchemaFactory } from './Infrastructure/Schemas/Review.schema.js';
import { ReviewRepositoryImpl } from './Infrastructure/Repositories/Review.repository.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { ProductModule } from '../Product/Product.module.js';
import { LocalStorageService } from '../../Shared/Storage/LocalStorage.service.js';
import { UploadAdmissionGuard } from '../../Shared/Guards/UploadAdmission.guard.js';
import { RedisCapacityLimiter } from '../../Shared/Redis/RedisCapacityLimiter.service.js';

@Module({
    imports: [
        MongooseModule.forFeature([{ name: ReviewSchema.name, schema: ReviewSchemaFactory }]),
        AuthSharedModule,
        ProductModule,
    ],
    controllers: [ReviewController],
    providers: [
        ReviewService,
        UploadAdmissionGuard,
        RedisCapacityLimiter,
        { provide: 'IReviewRepository', useClass: ReviewRepositoryImpl },
        { provide: 'IStorageService', useClass: LocalStorageService },
    ],
})
export class ReviewModule {}