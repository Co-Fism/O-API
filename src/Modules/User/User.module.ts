import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserController } from './Application/Controllers/User.controller.js';
import { UserService } from './Application/Services/User.service.js';
import { UserSchema, UserSchemaFactory } from './Infrastructure/Schemas/User.schema.js';
import { UserRepositoryImpl } from './Infrastructure/Repositories/User.repsitory.impl.js';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { NotificationModule } from '../Notification/Notification.module.js';
import { SellerApplicationController } from './SellerApplication/Application/Controllers/SellerApplication.controller.js';
import { SellerApplicationDocumentsController } from './SellerApplication/Application/Controllers/SellerApplicationDocuments.controller.js';
import { PrivateSellerDocumentStorage } from './SellerApplication/Infrastructure/Storage/PrivateSellerDocumentStorage.service.js';
import { SellerDocumentMalwareScanner } from './SellerApplication/Infrastructure/Security/SellerDocumentMalwareScanner.service.js';
import { SELLER_DOCUMENT_MALWARE_SCANNER } from './SellerApplication/Application/Ports/SellerDocumentMalwareScanner.port.js';
import { SellerApplicationService } from './SellerApplication/Application/Services/SellerApplication.service.js';
import { UploadAdmissionGuard } from '../../Shared/Guards/UploadAdmission.guard.js';
import { RedisCapacityLimiter } from '../../Shared/Redis/RedisCapacityLimiter.service.js';
import { SellerApplicationSchema, SellerApplicationSchemaFactory } from './SellerApplication/Infrastructure/Schemas/SellerApplication.schema.js';
import { SellerDocumentAccessAuditSchema, SellerDocumentAccessAuditSchemaFactory } from './SellerApplication/Infrastructure/Schemas/SellerDocumentAccessAudit.schema.js';
import { SellerApplicationLifecycleAuditSchema, SellerApplicationLifecycleAuditSchemaFactory } from './SellerApplication/Infrastructure/Schemas/SellerApplicationLifecycleAudit.schema.js';
import { SellerApplicationLifecycleAuditService } from './SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleAudit.service.js';
import { SellerApplicationLifecycleAuditMiddleware } from './SellerApplication/Infrastructure/Audit/SellerApplicationLifecycleAudit.middleware.js';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: UserSchema.name, schema: UserSchemaFactory },
      { name: SellerApplicationSchema.name, schema: SellerApplicationSchemaFactory },
      { name: SellerDocumentAccessAuditSchema.name, schema: SellerDocumentAccessAuditSchemaFactory },
      { name: SellerApplicationLifecycleAuditSchema.name, schema: SellerApplicationLifecycleAuditSchemaFactory },
    ]),
    AuthSharedModule,
    NotificationModule,
  ],
  controllers: [UserController, SellerApplicationController, SellerApplicationDocumentsController],
  providers: [
    UserService,
    SellerApplicationService,
    UploadAdmissionGuard,
    RedisCapacityLimiter,
    PrivateSellerDocumentStorage,
    SellerApplicationLifecycleAuditService,
    SellerApplicationLifecycleAuditMiddleware,
    { provide: SELLER_DOCUMENT_MALWARE_SCANNER, useClass: SellerDocumentMalwareScanner },
    { provide: 'IUserRepository', useClass: UserRepositoryImpl },
  ],
  exports: [UserService, 'IUserRepository'],
})
export class UserModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(SellerApplicationLifecycleAuditMiddleware)
      .forRoutes(SellerApplicationController, SellerApplicationDocumentsController);
  }
}
