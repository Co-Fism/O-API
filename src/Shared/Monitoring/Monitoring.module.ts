import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { RedisModule } from '../Redis/Redis.module.js';
import { AuthSharedModule } from '../AuthShared.module.js';
import { UserModule } from '../../Modules/User/User.module.js';
import { InfrastructureMetricsAccessGuard } from './InfrastructureMetricsAccess.guard.js';
import { StructuredLogService } from './StructuredLog.service.js';
import { RequestContextService } from './RequestContext.service.js';
import { RequestContextInterceptor } from './RequestContext.interceptor.js';
import { InfrastructureStatusService } from './InfrastructureStatus.service.js';
import { InfrastructureStatusController } from './InfrastructureStatus.controller.js';

@Global()
@Module({
    imports: [ConfigModule, MongooseModule, RedisModule, AuthSharedModule, UserModule],
    controllers: [InfrastructureStatusController],
    providers: [StructuredLogService, RequestContextService, RequestContextInterceptor, InfrastructureStatusService, InfrastructureMetricsAccessGuard],
    exports: [StructuredLogService, RequestContextService, RequestContextInterceptor, InfrastructureStatusService],
})
export class MonitoringModule {}
