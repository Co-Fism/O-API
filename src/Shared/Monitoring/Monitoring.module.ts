import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { RedisModule } from '../Redis/Redis.module.js';
import { StructuredLogService } from './StructuredLog.service.js';
import { RequestContextService } from './RequestContext.service.js';
import { RequestContextInterceptor } from './RequestContext.interceptor.js';
import { InfrastructureStatusService } from './InfrastructureStatus.service.js';
import { InfrastructureStatusController } from './InfrastructureStatus.controller.js';

@Global()
@Module({
    imports: [ConfigModule, MongooseModule, RedisModule],
    controllers: [InfrastructureStatusController],
    providers: [StructuredLogService, RequestContextService, RequestContextInterceptor, InfrastructureStatusService],
    exports: [StructuredLogService, RequestContextService, RequestContextInterceptor, InfrastructureStatusService],
})
export class MonitoringModule {}
