import { DynamicModule, MiddlewareConsumer, Module, NestModule, Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthSharedModule } from '../../Shared/AuthShared.module.js';
import { RedisModule } from '../../Shared/Redis/Redis.module.js';
import { NotificationModule } from '../Notification/Notification.module.js';
import { SellerApplicationController } from './Application/Controllers/SellerApplication.controller.js';
import { SellerApplicationDocumentsController } from './Application/Controllers/SellerApplicationDocuments.controller.js';
import { PrivateSellerDocumentStorage } from './Infrastructure/Storage/PrivateSellerDocumentStorage.service.js';
import { SellerDocumentMalwareScanner } from './Infrastructure/Security/SellerDocumentMalwareScanner.service.js';
import { SELLER_DOCUMENT_MALWARE_SCANNER } from './Application/Ports/SellerDocumentMalwareScanner.port.js';
import { SellerApplicationService } from './Application/Services/SellerApplication.service.js';
import { SellerApplicationSchema, SellerApplicationSchemaFactory } from './Infrastructure/Schemas/SellerApplication.schema.js';
import { SellerDocumentAccessAuditSchema, SellerDocumentAccessAuditSchemaFactory } from './Infrastructure/Schemas/SellerDocumentAccessAudit.schema.js';
import { SellerApplicationLifecycleAuditSchema, SellerApplicationLifecycleAuditSchemaFactory } from './Infrastructure/Schemas/SellerApplicationLifecycleAudit.schema.js';
import { SellerApplicationLifecycleAuditService } from './Infrastructure/Audit/SellerApplicationLifecycleAudit.service.js';
import { SellerApplicationLifecycleAuditMiddleware } from './Infrastructure/Audit/SellerApplicationLifecycleAudit.middleware.js';
import { PCCSellerApplicationModule } from './PCCSellerApplication/PCCSellerApplication.module.js';

/**
 * Deliberately not imported by AppModule.
 * User identity/access integration is intentionally unwired until the official
 * User Gateway contract and its governed adapter are implemented.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SellerApplicationSchema.name, schema: SellerApplicationSchemaFactory },
      { name: SellerDocumentAccessAuditSchema.name, schema: SellerDocumentAccessAuditSchemaFactory },
      { name: SellerApplicationLifecycleAuditSchema.name, schema: SellerApplicationLifecycleAuditSchemaFactory },
    ]),
    AuthSharedModule,
    RedisModule,
    NotificationModule,
    PCCSellerApplicationModule,
  ],
  controllers: [SellerApplicationController, SellerApplicationDocumentsController],
  providers: [
    SellerApplicationService,
    PrivateSellerDocumentStorage,
    SellerApplicationLifecycleAuditService,
    SellerApplicationLifecycleAuditMiddleware,
    { provide: SELLER_DOCUMENT_MALWARE_SCANNER, useClass: SellerDocumentMalwareScanner },
  ],
})
export class SellerApplicationModule implements NestModule {
  static registerUserGateway(provider: Provider, imports: DynamicModule['imports'] = []): DynamicModule {
    return { module: SellerApplicationModule, imports, providers: [provider] };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(SellerApplicationLifecycleAuditMiddleware)
      .forRoutes(SellerApplicationController, SellerApplicationDocumentsController);
  }
}
