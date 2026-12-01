import { Module } from '@nestjs/common';
import { AuthSharedModule } from '../../../Shared/AuthShared.module.js';
import { MonitoringIntelligenceController } from './Application/Controllers/MonitoringIntelligence.controller.js';
import { MonitoringIntelligenceService } from './Application/Services/MonitoringIntelligence.service.js';
import { INTELLIGENCE_LOG_REPOSITORY } from './Domain/Repositories/IntelligenceLog.repository.interface.js';
import { JsonlIntelligenceLogRepository } from './Infrastructure/Repositories/JsonlIntelligenceLog.repository.js';

@Module({
    imports: [AuthSharedModule],
    controllers: [MonitoringIntelligenceController],
    providers: [
        MonitoringIntelligenceService,
        JsonlIntelligenceLogRepository,
        { provide: INTELLIGENCE_LOG_REPOSITORY, useExisting: JsonlIntelligenceLogRepository },
    ],
    exports: [MonitoringIntelligenceService],
})
export class MIModule {}
