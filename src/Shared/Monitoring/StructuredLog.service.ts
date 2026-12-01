import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Logger } from 'nestjs-pino';
import { appendFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { RequestContextService } from './RequestContext.service.js';

type LogLevel = 'info' | 'warn' | 'error' | 'debug';
type LogCategory =
    | 'slow' | 'database' | 'databaseError' | 'token' | 'security'
    | 'serverError' | 'clientError' | 'throttle' | 'business'
    | 'background' | 'external' | 'incident';

const FILES: Record<LogCategory, string> = {
    slow: 'slow-operations.jsonl',
    database: 'database-changes.jsonl',
    databaseError: 'database-errors.jsonl',
    token: 'token-events.jsonl',
    security: 'security-events.jsonl',
    serverError: 'server-errors.jsonl',
    clientError: 'client-errors.jsonl',
    throttle: 'throttle-spam.jsonl',
    business: 'business-events.jsonl',
    background: 'background-jobs.jsonl',
    external: 'external-services.jsonl',
    incident: 'infrastructure-incidents.jsonl',
};

type SlowGroup = {
    count: number;
    totalDurationMs: number;
    averageDurationMs: number;
    minDurationMs: number;
    maxDurationMs: number;
};

@Injectable()
export class StructuredLogService {
    private readonly directory = path.join(process.cwd(), 'logs');
    private readonly slowStatsPath = path.join(this.directory, 'slow-operations-stats.json');
    private readonly slowGroups = new Map<string, SlowGroup>();
    private initialized = false;
    private initialization?: Promise<void>;
    private statsWriteQueue: Promise<void> = Promise.resolve();
    private readonly fileWriteQueues = new Map<string, Promise<void>>();
    private monitoringWriteQueue: Promise<void> = Promise.resolve();
    private monitoringSequence = 0;
    private monitoringPreviousHash = '0'.repeat(64);
    private monitoringChainLoaded = false;
    private readonly monitoringEvidencePath = path.join(this.directory, 'monitoring-evidence.jsonl');
    private readonly maxFileSizeBytes = 10 * 1024 * 1024;
    private readonly rotatedFileCount = 3;

    constructor(
        private readonly logger: Logger,
        private readonly requestContext: RequestContextService,
        private readonly config: ConfigService,
    ) {}

    private async initialize(): Promise<void> {
        if (this.initialized) return;
        if (!this.initialization) {
            this.initialization = (async () => {
                await mkdir(this.directory, { recursive: true });
                try {
                    const saved = JSON.parse(await readFile(this.slowStatsPath, 'utf8')) as { groups?: Record<string, SlowGroup> };
                    for (const [key, value] of Object.entries(saved.groups ?? {})) this.slowGroups.set(key, value);
                } catch {
                    // A missing or malformed summary is rebuilt from new observations.
                }
                this.initialized = true;
            })();
        }
        await this.initialization;
    }

    private sanitize(value: unknown, key = ''): unknown {
        if (/^(authorization|cookie|set-cookie|password|currentPassword|token|accessToken|refreshToken|secret|otp|code|email|phone|userId|actorId|targetUserId|sub|jti|body|query|filter|payload|credential)$/i.test(key)) {
            return '[REDACTED]';
        }
        if (Array.isArray(value)) return value.map((item) => this.sanitize(item));
        if (value && typeof value === 'object') {
            return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
                childKey, this.sanitize(childValue, childKey),
            ]));
        }
        if (typeof value === 'string') return value.length > 500 ? value.slice(0, 500) : value;
        return value;
    }

    async record(
        category: LogCategory,
        level: LogLevel,
        event: string,
        data: Record<string, unknown> = {},
        message = event,
    ): Promise<void> {
        const record = this.sanitize({
            time: new Date().toISOString(),
            category: category.toUpperCase(),
            event,
            ...this.requestContext.get(),
            ...data,
        }) as Record<string, unknown>;

        const method = level === 'info' ? 'log' : level;
        const logMethod = (this.logger as unknown as Record<string, (obj: object, msg: string) => void>)[method];
        logMethod?.call(this.logger, record, message);

        try {
            await this.initialize();
            const line = JSON.stringify(record) + '\n';
            await this.appendRotating(FILES[category], line);
        } catch (error) {
            this.logger.error({
                category: category.toUpperCase(),
                event,
                persistenceError: error instanceof Error ? error.message : 'unknown',
            }, 'Failed to persist categorized log');
        }
    }

    private async appendRotating(fileName: string, line: string): Promise<void> {
        const filePath = path.join(this.directory, fileName);
        const previous = this.fileWriteQueues.get(fileName) ?? Promise.resolve();
        const current = previous.then(async () => {
            let currentSize = 0;
            try {
                currentSize = (await stat(filePath)).size;
            } catch {
                // The log file has not been created yet.
            }

            if (currentSize + Buffer.byteLength(line, 'utf8') > this.maxFileSizeBytes) {
                await rm(`${filePath}.${this.rotatedFileCount}`, { force: true });
                for (let index = this.rotatedFileCount - 1; index >= 1; index -= 1) {
                    try {
                        await rename(`${filePath}.${index}`, `${filePath}.${index + 1}`);
                    } catch {
                        // Older rotation slots are optional.
                    }
                }
                try {
                    await rename(filePath, `${filePath}.1`);
                } catch {
                    // Another process may have rotated the file; append to a fresh file.
                }
            }

            await appendFile(filePath, line, { encoding: 'utf8' });
        });
        this.fileWriteQueues.set(fileName, current.catch((error) => {
            this.logger.error({
                fileName,
                persistenceError: error instanceof Error ? error.message : 'unknown',
            }, 'Failed to append categorized log file');
        }));
        await this.fileWriteQueues.get(fileName);
    }


    /**
     * Append-only, hash-chained monitoring evidence. Each record commits to the
     * previous record, making accidental edits, deletions and reordering detectable.
     * This is tamper-evident, not a digital signature or a substitute for trusted
     * timestamping / off-host immutable retention.
     */
    async recordMonitoringSample(sample: Record<string, unknown>): Promise<void> {
        this.monitoringWriteQueue = this.monitoringWriteQueue.catch(() => undefined).then(async () => {
            await this.initialize();
            if (!this.monitoringChainLoaded) {
                let content = '';
                try {
                    content = await readFile(this.monitoringEvidencePath, 'utf8');
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                }

                let expectedPreviousHash = '0'.repeat(64);
                let expectedSequence = 0;
                for (const line of content.split('\n').filter(Boolean)) {
                    const entry = JSON.parse(line) as {
                        schemaVersion: number; sequence: number; previousHash: string;
                        recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string;
                    };
                    const { hash, signature, ...unsigned } = entry;
                    const calculated = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                    if (entry.schemaVersion !== 1 || entry.sequence !== expectedSequence + 1
                        || entry.previousHash !== expectedPreviousHash || hash !== calculated) {
                        throw new Error('Monitoring evidence hash-chain verification failed');
                    }
                    const hmacSecret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                    if (entry.signature) {
                        if (!hmacSecret) throw new Error('Evidence HMAC secret is required to verify existing signatures');
                        const expectedSignature = createHmac('sha256', hmacSecret).update(hash).digest('hex');
                        const actual = Buffer.from(entry.signature, 'hex');
                        const expected = Buffer.from(expectedSignature, 'hex');
                        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                            throw new Error('Monitoring evidence signature verification failed');
                        }
                    }
                    expectedSequence = entry.sequence;
                    expectedPreviousHash = hash;
                }
                this.monitoringSequence = expectedSequence;
                this.monitoringPreviousHash = expectedPreviousHash;
                this.monitoringChainLoaded = true;
            }

            const sanitized = this.sanitize(sample) as Record<string, unknown>;
            const unsigned = {
                schemaVersion: 1,
                sequence: this.monitoringSequence + 1,
                previousHash: this.monitoringPreviousHash,
                recordedAt: new Date().toISOString(),
                sample: sanitized,
            };
            const hash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
            const hmacSecret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
            const signature = hmacSecret
                ? createHmac('sha256', hmacSecret).update(hash).digest('hex')
                : undefined;
            const line = JSON.stringify({ ...unsigned, hash, ...(signature ? { signature } : {}) }) + '\n';
            const evidenceFile = await open(this.monitoringEvidencePath, 'a');
            try {
                await evidenceFile.writeFile(line, 'utf8');
                await evidenceFile.sync();
            } finally {
                await evidenceFile.close();
            }
            this.monitoringSequence = unsigned.sequence;
            this.monitoringPreviousHash = hash;
        }).catch((error) => {
            this.logger.error({
                event: 'monitoring_evidence_write_failed',
                persistenceError: error instanceof Error ? error.message : 'unknown',
            }, 'Failed to persist monitoring evidence');
        });
        await this.monitoringWriteQueue;
    }

    /**
     * Read and verify the append-only monitoring evidence on demand.
     * Aggregates only operational numeric measurements; identifiers and chain
     * metadata are never included in the numeric summaries.
     */
    async getMonitoringEvidence(requestedLimit = 1000, requestedRange = '24h') {
        await this.initialize();
        const limit = Math.max(1, Math.min(10000, Math.floor(requestedLimit) || 1000));
        const rangeDurations: Record<string, number> = {
            '1h': 60 * 60 * 1000,
            '6h': 6 * 60 * 60 * 1000,
            '12h': 12 * 60 * 60 * 1000,
            '24h': 24 * 60 * 60 * 1000,
            '7d': 7 * 24 * 60 * 60 * 1000,
            '30d': 30 * 24 * 60 * 60 * 1000,
            '90d': 90 * 24 * 60 * 60 * 1000,
        };
        if (requestedRange !== 'all' && !rangeDurations[requestedRange]) {
            throw new Error('range must be one of: 1h, 6h, 12h, 24h, 7d, 30d, 90d, all');
        }
        const rangeStart = requestedRange === 'all' ? Number.NEGATIVE_INFINITY : Date.now() - rangeDurations[requestedRange];
        const aggregates = new Map<string, { count: number; total: number; min: number; max: number; latest: number }>();
        const samples: Array<Record<string, unknown>> = [];
        let totalSamples = 0;
        let rangeSamples = 0;
        let signedSamples = 0;
        let firstRecordedAt: string | null = null;
        let lastRecordedAt: string | null = null;
        let firstInRange: string | null = null;
        let lastInRange: string | null = null;
        let previousHash = '0'.repeat(64);
        let expectedSequence = 0;
        const hmacSecret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');

        const addNumbers = (value: unknown, prefix: string): void => {
            if (Array.isArray(value)) {
                value.forEach((item, index) => addNumbers(item, `${prefix}[${index}]`));
                return;
            }
            if (!value || typeof value !== 'object') {
                if (typeof value !== 'number' || !Number.isFinite(value)) return;
                const metric = prefix.split('.').pop() ?? '';
                if (!/(Percent|Ms|Bytes)$/i.test(metric) && !prefix.includes('loadAverage[')) return;
                const current = aggregates.get(prefix) ?? { count: 0, total: 0, min: value, max: value, latest: value };
                current.count += 1;
                current.total += value;
                current.min = Math.min(current.min, value);
                current.max = Math.max(current.max, value);
                current.latest = value;
                aggregates.set(prefix, current);
                return;
            }
            for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
                addNumbers(child, prefix ? `${prefix}.${key}` : key);
            }
        };

        let stream;
        try {
            stream = createReadStream(this.monitoringEvidencePath, { encoding: 'utf8' });
            const lines = createInterface({ input: stream, crlfDelay: Infinity });
            for await (const line of lines) {
                if (!line.trim()) continue;
                let entry: {
                    schemaVersion: number; sequence: number; previousHash: string;
                    recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string;
                };
                try {
                    entry = JSON.parse(line);
                } catch {
                    throw new Error('Monitoring evidence contains an invalid JSON record');
                }
                const { hash, signature, ...unsigned } = entry;
                const calculated = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                if (entry.schemaVersion !== 1 || entry.sequence !== expectedSequence + 1
                    || entry.previousHash !== previousHash || hash !== calculated) {
                    throw new Error('Monitoring evidence hash-chain verification failed');
                }
                if (signature) {
                    if (!hmacSecret) throw new Error('Evidence HMAC secret is required to verify signed records');
                    const expectedSignature = createHmac('sha256', hmacSecret).update(hash).digest('hex');
                    const actual = Buffer.from(signature, 'hex');
                    const expected = Buffer.from(expectedSignature, 'hex');
                    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                        throw new Error('Monitoring evidence signature verification failed');
                    }
                    signedSamples += 1;
                }
                expectedSequence = entry.sequence;
                previousHash = hash;
                totalSamples += 1;
                firstRecordedAt ??= entry.recordedAt;
                lastRecordedAt = entry.recordedAt;

                const recordedAtMs = Date.parse(entry.recordedAt);
                if (!Number.isFinite(recordedAtMs) || recordedAtMs < rangeStart) continue;
                rangeSamples += 1;
                firstInRange ??= entry.recordedAt;
                lastInRange = entry.recordedAt;
                addNumbers(entry.sample?.resources, 'resources');
                addNumbers(entry.sample?.services, 'services');
                samples.push({
                    sequence: entry.sequence,
                    recordedAt: entry.recordedAt,
                    observedAt: entry.sample?.observedAt ?? null,
                    instanceId: entry.sample?.instanceId ?? null,
                    overallStatus: entry.sample?.overallStatus ?? 'unknown',
                    intervalMs: entry.sample?.intervalMs ?? null,
                    services: entry.sample?.services ?? [],
                    resources: entry.sample?.resources ?? null,
                });
                if (samples.length > limit) samples.shift();
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        } finally {
            stream?.destroy();
        }

        return {
            integrity: {
                status: totalSamples > 0 ? 'verified' : 'empty',
                algorithm: 'SHA-256 hash chain',
                hmac: signedSamples === totalSamples && totalSamples > 0 ? 'verified' : 'partial_or_not_configured',
                signedSamples,
                totalSamples,
                firstRecordedAt,
                lastRecordedAt,
                lastSequence: expectedSequence,
                lastHash: previousHash,
            },
            range: {
                requested: requestedRange,
                from: Number.isFinite(rangeStart) ? new Date(rangeStart).toISOString() : null,
                to: new Date().toISOString(),
                matchingSamples: rangeSamples,
                firstRecordedAt: firstInRange,
                lastRecordedAt: lastInRange,
            },
            pagination: {
                returnedSamples: samples.length,
                matchingSamples: rangeSamples,
                limit,
                truncated: rangeSamples > samples.length,
            },
            averages: Object.fromEntries([...aggregates.entries()].map(([key, value]) => [key, {
                count: value.count,
                average: Number((value.total / value.count).toFixed(2)),
                min: value.min,
                max: value.max,
                latest: value.latest,
            }])),
            samples,
        };
    }

    async recordSlow(command: string, durationMs: number, thresholdMs: number, databaseName?: string): Promise<void> {
        await this.record('slow', 'warn', 'mongodb.slow_operation', {
            database: databaseName, command, durationMs, thresholdMs,
        }, 'Slow database operation');

        const groupKey = databaseName ? `${databaseName}.${command}` : command;
        const current = this.slowGroups.get(groupKey) ?? {
            count: 0, totalDurationMs: 0, averageDurationMs: 0,
            minDurationMs: durationMs, maxDurationMs: durationMs,
        };
        current.count += 1;
        current.totalDurationMs += durationMs;
        current.averageDurationMs = Number((current.totalDurationMs / current.count).toFixed(2));
        current.minDurationMs = Math.min(current.minDurationMs, durationMs);
        current.maxDurationMs = Math.max(current.maxDurationMs, durationMs);
        this.slowGroups.set(groupKey, current);

        const summary = Object.fromEntries(
            [...this.slowGroups.entries()].sort((a, b) => b[1].totalDurationMs - a[1].totalDurationMs),
        );
        const slowestByMaxDuration = Object.fromEntries(
            [...this.slowGroups.entries()].sort((a, b) => b[1].maxDurationMs - a[1].maxDurationMs),
        );
        const snapshot = {
            updatedAt: new Date().toISOString(),
            groups: summary,
            totals: {
                operationGroups: this.slowGroups.size,
                count: [...this.slowGroups.values()].reduce((sum, item) => sum + item.count, 0),
                averageDurationMs: this.averageAll(),
                maxDurationMs: Math.max(...[...this.slowGroups.values()].map((item) => item.maxDurationMs)),
                minDurationMs: Math.min(...[...this.slowGroups.values()].map((item) => item.minDurationMs)),
            },
            slowestByTotalDuration: summary,
            slowestByMaxDuration,
        };
        const tempPath = this.slowStatsPath + '.tmp';
        this.statsWriteQueue = this.statsWriteQueue.catch(() => undefined).then(async () => {
            await writeFile(tempPath, JSON.stringify(snapshot, null, 2), 'utf8');
            await rename(tempPath, this.slowStatsPath);
        });
        try {
            await this.statsWriteQueue;
        } catch (error) {
            this.logger.error({
                event: 'slow_operation_stats_write_failed',
                persistenceError: error instanceof Error ? error.message : 'unknown',
            }, 'Failed to persist slow operation statistics');
        }
    }

    private averageAll(): number {
        const values = [...this.slowGroups.values()];
        const count = values.reduce((sum, item) => sum + item.count, 0);
        const total = values.reduce((sum, item) => sum + item.totalDurationMs, 0);
        return count ? Number((total / count).toFixed(2)) : 0;
    }
}
