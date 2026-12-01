import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthSharedModule } from '../../../Shared/AuthShared.module.js';
import { UserModule } from '../../User/User.module.js';
import { MonitoringIntelligenceController } from './Application/Controllers/MonitoringIntelligence.controller.js';
import { MonitoringIntelligenceService } from './Application/Services/MonitoringIntelligence.service.js';
import { MonitoringAIService } from './Application/Services/MonitoringAI.service.js';
import { INTELLIGENCE_LOG_REPOSITORY } from './Domain/Repositories/IntelligenceLog.repository.interface.js';
import { AI_ANALYSIS_PROVIDER } from './Domain/AI/AIAnalysisProvider.interface.js';
import { JsonlIntelligenceLogRepository } from './Infrastructure/Repositories/JsonlIntelligenceLog.repository.js';
import { OpenAICompatibleAnalysisProvider } from './Infrastructure/AI/OpenAICompatibleAnalysisProvider.js';
import { MIAdminAccessGuard } from './Infrastructure/Security/MIAdminAccess.guard.js';

@Module({
    imports: [ConfigModule, AuthSharedModule, UserModule],
    controllers: [MonitoringIntelligenceController],
    providers: [
        MonitoringIntelligenceService,
        MonitoringAIService,
        JsonlIntelligenceLogRepository,
        OpenAICompatibleAnalysisProvider,
        MIAdminAccessGuard,
        { provide: INTELLIGENCE_LOG_REPOSITORY, useExisting: JsonlIntelligenceLogRepository },
        { provide: AI_ANALYSIS_PROVIDER, useExisting: OpenAICompatibleAnalysisProvider },
    ],
    exports: [MonitoringIntelligenceService, MonitoringAIService],
})
export class MIModule {}
