import { Inject, Injectable } from '@nestjs/common';
import { MonitoringIntelligenceService } from './MonitoringIntelligence.service.js';
import { AI_ANALYSIS_PROVIDER, IAIAnalysisProvider } from '../../Domain/AI/AIAnalysisProvider.interface.js';

function safeGroups(value: unknown): unknown[] {
    if (!Array.isArray(value)) return [];
    return value.slice(0, 20).map((item) => {
        if (!item || typeof item !== 'object') return null;
        const group = item as Record<string, unknown>;
        const rawKey = typeof group.key === 'string' ? group.key : 'unclassified';
        // Never export free-form messages or identifiers as group labels.
        const normalizedKey = (rawKey.split(/[?#]/, 1)[0] ?? '')
            .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, ':id')
            .replace(/\b[0-9a-f]{24}\b/gi, ':id')
            .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ':ip')
            .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ':email')
            .replace(/\/(?:\d{2,}|[A-Za-z0-9_-]{32,})(?=\/|$)/g, '/:id');
        const safeKey = /^[a-zA-Z0-9_.:/-]{1,100}$/.test(normalizedKey) ? normalizedKey : 'redacted';
        return {
            key: safeKey,
            count: typeof group.count === 'number' ? group.count : 0,
            averageDurationMs: typeof group.averageDurationMs === 'number' ? group.averageDurationMs : null,
            minDurationMs: typeof group.minDurationMs === 'number' ? group.minDurationMs : null,
            maxDurationMs: typeof group.maxDurationMs === 'number' ? group.maxDurationMs : null,
        };
    }).filter(Boolean);
}

@Injectable()
export class MonitoringAIService {
    constructor(
        private readonly intelligence: MonitoringIntelligenceService,
        @Inject(AI_ANALYSIS_PROVIDER) private readonly provider: IAIAnalysisProvider,
    ) {}

    async analyze(range = '24h') {
        // Local analysis is authoritative and always completes before optional cloud offloading.
        // Build one consistent snapshot from one bounded JSONL read. Re-reading the same
        // log set for errors and slow operations would multiply disk I/O per AI request.
        const overview = await this.intelligence.overview(range);
        const generatedAt = overview.generatedAt;
        const errorCategories = new Set(['serverError', 'clientError', 'databaseError', 'security', 'incident']);
        const local = {
            mode: 'local',
            generatedAt,
            range,
            overview,
            errors: {
                range,
                generatedAt,
                count: overview.errors.count,
                byEvent: overview.errors.top,
                byCategory: Object.entries(overview.categories)
                    .filter(([category]) => errorCategories.has(category))
                    .map(([key, count]) => ({ key, count })),
            },
            slowOperations: {
                range,
                generatedAt,
                count: overview.slowOperations.count,
                latency: overview.slowOperations.latency,
                groups: overview.slowOperations.top,
            },
            externalAI: { attempted: false, available: this.provider.isAvailable(), status: 'not_attempted' as string },
            aiAnalysis: null as Awaited<ReturnType<IAIAnalysisProvider['analyze']>> | null,
        };

        if (!this.provider.isAvailable()) {
            local.externalAI.status = 'unavailable_using_local_analysis';
            return local;
        }

        try {
            // Export bounded aggregates only. Do not send raw logs, free-form messages,
            // request bodies, credentials, IP/user identifiers or trace payloads.
            const aiAnalysis = await this.provider.analyze({
                range,
                overview: {
                    recordsAnalyzed: overview.recordsAnalyzed,
                    categories: overview.categories,
                    endpoints: safeGroups(overview.endpoints),
                    errors: { count: overview.errors.count, top: safeGroups(overview.errors.top) },
                    slowOperations: {
                        count: overview.slowOperations.count,
                        latency: overview.slowOperations.latency,
                        top: safeGroups(overview.slowOperations.top),
                    },
                },
                errors: {
                    count: local.errors.count,
                    byEvent: safeGroups(local.errors.byEvent),
                    byCategory: safeGroups(local.errors.byCategory),
                },
                slowOperations: {
                    count: local.slowOperations.count,
                    latency: local.slowOperations.latency,
                    groups: safeGroups(local.slowOperations.groups),
                },
            });
            return { ...local, mode: 'hybrid', externalAI: { attempted: true, available: true, status: 'success' }, aiAnalysis };
        } catch {
            // Provider failure is intentionally isolated: never fail local monitoring.
            return { ...local, externalAI: { attempted: true, available: false, status: 'failed_using_local_analysis' } };
        }
    }
}
