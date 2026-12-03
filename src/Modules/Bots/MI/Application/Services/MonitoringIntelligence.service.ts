import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { IntelligenceCategory, IntelligenceLogRecord } from '../../Domain/Entities/IntelligenceLog.entity.js';
import { IIntelligenceLogRepository, INTELLIGENCE_LOG_REPOSITORY } from '../../Domain/Repositories/IntelligenceLog.repository.interface.js';

const ERROR_CATEGORIES: IntelligenceCategory[] = ['serverError', 'clientError', 'databaseError', 'security', 'incident'];
function safeGroupKey(value: unknown): string {
    if (typeof value !== 'string') return 'unknown';
    const normalized = (value.trim().split(/[?#]/, 1)[0] ?? '')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, ':id')
        .replace(/\b[0-9a-f]{24}\b/gi, ':id')
        .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, ':ip')
        .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ':email')
        .replace(/\/(?:\d{2,}|[A-Za-z0-9_-]{32,})(?=\/|$)/g, '/:id')
        .replace(/[^a-zA-Z0-9_.:/-]/g, '_')
        .slice(0, 100);
    return normalized || 'unknown';
}

const ALL_CATEGORIES: IntelligenceCategory[] = [
    'slow', 'database', 'databaseError', 'token', 'security', 'serverError',
    'clientError', 'throttle', 'business', 'background', 'external', 'incident',
];

@Injectable()
export class MonitoringIntelligenceService {
    constructor(@Inject(INTELLIGENCE_LOG_REPOSITORY) private readonly logs: IIntelligenceLogRepository) {}

    private async read(range: string, limit: number, categories = ALL_CATEGORIES) {
        const duration = this.rangeMs(range);
        const to = new Date();
        return this.logs.find({ categories, from: new Date(to.getTime() - duration), to, limit });
    }

    private rangeMs(range: string): number {
        const ranges: Record<string, number> = {
            '1h': 3_600_000, '6h': 21_600_000, '12h': 43_200_000,
            '24h': 86_400_000, '3d': 259_200_000, '7d': 604_800_000, '30d': 2_592_000_000,
        };
        const value = ranges[range];
        if (!value) throw new BadRequestException('range must be one of 1h, 6h, 12h, 24h, 3d, 7d, 30d');
        return value;
    }

    private duration(record: IntelligenceLogRecord): number | undefined {
        const value = record.durationMs ?? record.duration ?? record.latencyMs;
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    }

    private percentile(values: number[], p: number): number | null {
        if (!values.length) return null;
        const sorted = [...values].sort((a, b) => a - b);
        return Number(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!.toFixed(2));
    }

    private latencySummary(records: IntelligenceLogRecord[]) {
        const values = records.map((item) => this.duration(item)).filter((v): v is number => v !== undefined);
        if (!values.length) return { count: 0, averageMs: null, minMs: null, maxMs: null, p50Ms: null, p95Ms: null, p99Ms: null };
        return {
            count: values.length,
            averageMs: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)),
            minMs: Math.min(...values), maxMs: Math.max(...values),
            p50Ms: this.percentile(values, .50), p95Ms: this.percentile(values, .95), p99Ms: this.percentile(values, .99),
        };
    }

    private group(records: IntelligenceLogRecord[], keyOf: (record: IntelligenceLogRecord) => string, limit = 10) {
        const groups = new Map<string, { count: number; totalDurationMs: number; durationCount: number; minDurationMs: number | null; maxDurationMs: number | null }>();
        for (const record of records) {
            const key = safeGroupKey(keyOf(record));
            const duration = this.duration(record);
            const current = groups.get(key) ?? { count: 0, totalDurationMs: 0, durationCount: 0, minDurationMs: null, maxDurationMs: null };
            current.count++;
            if (duration !== undefined) {
                current.totalDurationMs += duration;
                current.durationCount++;
                current.minDurationMs = current.minDurationMs === null ? duration : Math.min(current.minDurationMs, duration);
                current.maxDurationMs = current.maxDurationMs === null ? duration : Math.max(current.maxDurationMs, duration);
            }
            groups.set(key, current);
        }
        return [...groups.entries()].map(([key, value]) => ({
            key, ...value,
            averageDurationMs: value.durationCount > 0
                ? Number((value.totalDurationMs / value.durationCount).toFixed(2)) : null,
        })).sort((a, b) => b.count - a.count).slice(0, limit);
    }

    async overview(range = '24h', limit = 5000) {
        const records = await this.read(range, limit);
        const byCategory = Object.fromEntries(ALL_CATEGORIES.map((category) => [
            category, records.filter((record) => String(record.category ?? '').toLowerCase() === category.toLowerCase()).length,
        ]));
        const errors = records.filter((record) => ERROR_CATEGORIES.some((category) => category.toLowerCase() === String(record.category ?? '').toLowerCase()));
        const slow = records.filter((record) => String(record.category ?? '').toLowerCase() === 'slow');
        return {
            range, generatedAt: new Date().toISOString(), recordsAnalyzed: records.length,
            endpoints: this.group(
                records.filter((record) => typeof record.route === 'string' || typeof record.path === 'string'),
                (record) => safeGroupKey(record.route ?? record.path),
            ),
            categories: byCategory, errors: { count: errors.length, top: this.group(errors, (r) => String(r.event ?? r.category ?? 'unknown')) },
            slowOperations: { count: slow.length, latency: this.latencySummary(slow), top: this.group(slow, (r) => String(r.command ?? r.operation ?? r.event ?? 'unknown')) },
        };
    }

    async errors(range = '24h', limit = 5000) {
        const records = await this.read(range, limit, ERROR_CATEGORIES);
        return {
            range, generatedAt: new Date().toISOString(), count: records.length,
            byEvent: this.group(records, (r) => String(r.event ?? r.category ?? 'unknown')),
            byCategory: this.group(records, (r) => String(r.category ?? 'unknown')),
        };
    }

    async slowOperations(range = '24h', limit = 5000) {
        const records = await this.read(range, limit, ['slow']);
        return { range, generatedAt: new Date().toISOString(), count: records.length, latency: this.latencySummary(records), groups: this.group(records, (r) => String(r.database && r.command ? r.database + '.' + r.command : r.command ?? r.event ?? 'unknown')) };
    }
}
