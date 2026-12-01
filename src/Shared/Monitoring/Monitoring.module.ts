import { Global, Module } from '@nestjs/common';
import { StructuredLogService } from './StructuredLog.service.js';

@Global()
@Module({
    providers: [StructuredLogService],
    exports: [StructuredLogService],
})
export class MonitoringModule {}
