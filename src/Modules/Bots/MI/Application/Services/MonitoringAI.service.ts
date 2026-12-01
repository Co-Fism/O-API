import { Inject, Injectable } from '@nestjs/common';
import { MonitoringIntelligenceService } from './MonitoringIntelligence.service.js';
import { AI_ANALYSIS_PROVIDER, IAIAnalysisProvider } from '../../Domain/AI/AIAnalysisProvider.interface.js';

@Injectable()
export class MonitoringAIService {
    constructor(
        private readonly intelligence: MonitoringIntelligenceService,
        @Inject(AI_ANALYSIS_PROVIDER) private readonly provider: IAIAnalysisProvider,
    ) {}

    async analyze(range = '24h') {
        // Local analysis is authoritative and always completes before optional cloud offloading.
        const [overview, errors, slowOperations] = await Promise.all([
            this.intelligence.overview(range),
            this.intelligence.errors(range),
            this.intelligence.slowOperations(range),
        ]);
        const local = {
            mode: 'local',
            generatedAt: new Date().toISOString(),
            range,
            overview,
            errors,
            slowOperations,
            externalAI: { attempted: false, available: this.provider.isAvailable(), status: 'not_attempted' as string },
            aiAnalysis: null as Awaited<ReturnType<IAIAnalysisProvider['analyze']>> | null,
        };

        if (!this.provider.isAvailable()) {
            local.externalAI.status = 'unavailable_using_local_analysis';
            return local;
        }

        // Only bounded aggregates are offloaded. Raw log lines, credentials, request bodies,
        // user identifiers, IP addresses and trace payloads are deliberately excluded.
        try {
            const aiAnalysis = await this.provider.analyze({
                range,
                overview: { recordsAnalyzed: overview.recordsAnalyzed, categories: overview.categories, endpoints: overview.endpoints, errors: overview.errors, slowOperations: overview.slowOperations },
                errors: { count: errors.count, byEvent: errors.byEvent, byCategory: errors.byCategory },
                slowOperations: { count: slowOperations.count, latency: slowOperations.latency, groups: slowOperations.groups },
            });
            return { ...local, mode: 'hybrid', externalAI: { attempted: true, available: true, status: 'success' }, aiAnalysis };
        } catch {
            // Provider failure is intentionally isolated: never fail the monitoring endpoint.
            return { ...local, externalAI: { attempted: true, available: true, status: 'failed_using_local_analysis' } };
        }
    }
}
