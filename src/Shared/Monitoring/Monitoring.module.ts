import { Global, Module } from '@nestjs/common';
import { StructuredLogService } from './StructuredLog.service.js';
import { RequestContextService } from './RequestContext.service.js';
import { RequestContextInterceptor } from './RequestContext.interceptor.js';

@Global()
@Module({
    providers: [StructuredLogService, RequestContextService, RequestContextInterceptor],
    exports: [StructuredLogService, RequestContextService, RequestContextInterceptor],
})
export class MonitoringModule {}
