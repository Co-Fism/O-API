import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import * as Sentry from '@sentry/nestjs';
import type { Connection } from 'mongoose';
import { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import { statfs, readFile } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import os from 'node:os';
import { StructuredLogService } from './StructuredLog.service.js';

export type ServiceState = 'operational' | 'degraded_performance' | 'major_outage' | 'not_configured';
type ServiceSnapshot = {
    name: string;
    status: ServiceState;
    checkedAt: string;
    latencyMs?: number;
    usagePercent?: number;
    message?: string;
    smtpDiagnostics?: SmtpProbeFailure['diagnostics'];
};
type SmtpFailureCategory = 'timeout_or_network' | 'authentication' | 'smtp_rejection' | 'unknown';

export type SmtpProbeFailure = {
    status: 'degraded_performance' | 'major_outage';
    message: string;
    diagnostics: {
        category: SmtpFailureCategory;
        consecutiveFailures: number;
        smtpErrorCode?: string;
        command?: string;
        responseCode?: number;
    };
};

/**
 * Convert Nodemailer failures into bounded, non-sensitive monitoring metadata.
 * Never retain error.message or SMTP response text: providers can echo credentials,
 * mailbox addresses, or other configuration values in those strings.
 */
export function classifySmtpProbeFailure(error: unknown, consecutiveFailures: number): SmtpProbeFailure {
    const candidate = error && typeof error === 'object'
        ? error as { code?: unknown; command?: unknown; responseCode?: unknown }
        : {};
    const rawCode = typeof candidate.code === 'string' ? candidate.code.toUpperCase() : undefined;
    const code = rawCode && /^[A-Z0-9_]{1,32}$/.test(rawCode) ? rawCode : undefined;
    const rawCommand = typeof candidate.command === 'string' ? candidate.command.toUpperCase() : undefined;
    const command = rawCommand && /^[A-Z][A-Z0-9_-]{0,15}(?: [A-Z0-9_-]{1,16})?$/.test(rawCommand) ? rawCommand : undefined;
    const responseCode = typeof candidate.responseCode === 'number'
        && Number.isInteger(candidate.responseCode)
        && candidate.responseCode >= 400 && candidate.responseCode <= 599
        ? candidate.responseCode
        : undefined;

    const authenticationFailure = code === 'EAUTH' || responseCode === 530
        || responseCode === 534 || responseCode === 535;
    const permanentSmtpRejection = responseCode !== undefined && responseCode >= 500;
    const networkFailureCodes = new Set([
        'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET', 'ECONNREFUSED',
        'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED',
        'ERR_TLS_CERT_ALTNAME_INVALID',
    ]);
    const category: SmtpFailureCategory = authenticationFailure
        ? 'authentication'
        : permanentSmtpRejection ? 'smtp_rejection'
            : code && networkFailureCodes.has(code) ? 'timeout_or_network' : 'unknown';

    const failures = Math.max(1, Math.floor(consecutiveFailures));
    const status = authenticationFailure || permanentSmtpRejection || failures >= 2
        ? 'major_outage'
        : 'degraded_performance';
    const message = category === 'authentication'
        ? 'SMTP authentication failed; verify provider credentials and account access'
        : category === 'smtp_rejection'
            ? 'SMTP server rejected the health check; verify provider policy and configuration'
            : category === 'timeout_or_network'
                ? 'SMTP health check could not complete because of a network or timeout failure'
                : 'SMTP health check failed; inspect the sanitized diagnostic metadata';

    return {
        status,
        message,
        diagnostics: {
            category,
            consecutiveFailures: failures,
            ...(code ? { smtpErrorCode: code } : {}),
            ...(command ? { command } : {}),
            ...(responseCode ? { responseCode } : {}),
        },
    };
}

type ProbeResult = Omit<ServiceSnapshot, 'checkedAt'>;
type ResourceMetrics = {
    host: {
        cpuPercent: number;
        cpuCores: number;
        loadAverage: number[];
        memoryTotalBytes: number;
        memoryUsedBytes: number;
        memoryFreeBytes: number;
        memoryUsagePercent: number;
        uptimeSeconds: number;
    };
    process: {
        memoryRssBytes: number;
        heapUsedBytes: number;
        heapTotalBytes: number;
        uptimeSeconds: number;
        eventLoopLagMs: number;
    };
    container?: {
        memoryLimitBytes: number;
        memoryUsedBytes: number;
        memoryUsagePercent: number;
    };
    disk: {
        totalBytes: number;
        usedBytes: number;
        availableBytes: number;
        usagePercent: number;
    };
};

@Injectable()
export class InfrastructureStatusService implements OnModuleInit, OnModuleDestroy {
    private readonly services = new Map<string, ServiceSnapshot>();
    private readonly lastChecked = new Map<string, ServiceState>();
    private readonly incidentStartedAt = new Map<string, number>();
    private timer?: ReturnType<typeof setInterval>;
    private checking = false;
    private updatedAt?: string;
    private latestMetrics?: ResourceMetrics;
    private previousCpu?: { idle: number; total: number };
    private readonly intervalMs: number;
    private readonly externalIntervalMs: number;
    private readonly degradedDiskPercent: number;
    private readonly outageDiskPercent: number;
    private readonly degradedMemoryPercent: number;
    private readonly outageMemoryPercent: number;
    private readonly degradedCpuPercent: number;
    private readonly outageCpuPercent: number;
    private lastExternalCheckAt = 0;
    private smtpConsecutiveFailures = 0;
    private readonly eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
    private readonly loadTestEventLoopDelay = monitorEventLoopDelay({ resolution: 10 });
    private readonly instanceId = randomUUID();

    constructor(
        private readonly config: ConfigService,
        @InjectConnection() private readonly mongo: Connection,
        @Inject('REDIS_CLIENT') private readonly redis: Redis,
        private readonly logs: StructuredLogService,
    ) {
        this.intervalMs = this.config.get<number>('INFRA_MONITOR_INTERVAL_MS') ?? 30000;
        this.externalIntervalMs = this.config.get<number>('INFRA_EXTERNAL_CHECK_INTERVAL_MS') ?? 60000;
        this.degradedDiskPercent = this.config.get<number>('INFRA_DISK_DEGRADED_PERCENT') ?? 85;
        this.outageDiskPercent = this.config.get<number>('INFRA_DISK_OUTAGE_PERCENT') ?? 95;
        this.degradedMemoryPercent = this.config.get<number>('INFRA_MEMORY_DEGRADED_PERCENT') ?? 85;
        this.outageMemoryPercent = this.config.get<number>('INFRA_MEMORY_OUTAGE_PERCENT') ?? 95;
        this.degradedCpuPercent = this.config.get<number>('INFRA_CPU_DEGRADED_PERCENT') ?? 85;
        this.outageCpuPercent = this.config.get<number>('INFRA_CPU_OUTAGE_PERCENT') ?? 95;
    }

    onModuleInit(): void {
        this.eventLoopDelay.enable();
        this.loadTestEventLoopDelay.enable();
        void this.checkAll();
        this.timer = setInterval(() => void this.checkAll(), this.intervalMs);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
        this.eventLoopDelay.disable();
        this.loadTestEventLoopDelay.disable();
    }

    private classify(usage: number, degraded: number, outage: number): ServiceState {
        return usage >= outage ? 'major_outage'
            : usage >= degraded ? 'degraded_performance' : 'operational';
    }

    private async readContainerMemory(): Promise<ResourceMetrics['container'] | undefined> {
        try {
            const [limitText, usageText] = await Promise.all([
                readFile('/sys/fs/cgroup/memory.max', 'utf8'),
                readFile('/sys/fs/cgroup/memory.current', 'utf8'),
            ]);
            if (limitText.trim() === 'max') return undefined;
            const memoryLimitBytes = Number(limitText.trim());
            const memoryUsedBytes = Number(usageText.trim());
            if (!Number.isFinite(memoryLimitBytes) || memoryLimitBytes <= 0) return undefined;
            return {
                memoryLimitBytes,
                memoryUsedBytes,
                memoryUsagePercent: Number((memoryUsedBytes / memoryLimitBytes * 100).toFixed(2)),
            };
        } catch {
            try {
                const [limitText, usageText] = await Promise.all([
                    readFile('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8'),
                    readFile('/sys/fs/cgroup/memory/memory.usage_in_bytes', 'utf8'),
                ]);
                const memoryLimitBytes = Number(limitText.trim());
                const memoryUsedBytes = Number(usageText.trim());
                if (!Number.isFinite(memoryLimitBytes) || memoryLimitBytes <= 0 || memoryLimitBytes > 2 ** 60) return undefined;
                return {
                    memoryLimitBytes,
                    memoryUsedBytes,
                    memoryUsagePercent: Number((memoryUsedBytes / memoryLimitBytes * 100).toFixed(2)),
                };
            } catch {
                return undefined;
            }
        }
    }

    private sampleCpu(): number {
        const cpus = os.cpus();
        let idle = 0;
        let total = 0;
        for (const cpu of cpus) {
            for (const value of Object.values(cpu.times)) total += value;
            idle += cpu.times.idle;
        }
        const previous = this.previousCpu;
        this.previousCpu = { idle, total };
        if (!previous) return 0;
        const totalDelta = total - previous.total;
        const idleDelta = idle - previous.idle;
        return totalDelta > 0 ? Number(((1 - idleDelta / totalDelta) * 100).toFixed(2)) : 0;
    }

    private async sampleResources(): Promise<ResourceMetrics> {
        const disk = await statfs(process.cwd());
        const diskTotal = disk.blocks * disk.bsize;
        const diskAvailable = disk.bavail * disk.bsize;
        const memoryTotal = os.totalmem();
        const memoryFree = os.freemem();
        const usage = process.memoryUsage();
        const container = await this.readContainerMemory();
        const diskUsagePercent = diskTotal > 0 ? (diskTotal - diskAvailable) / diskTotal * 100 : 0;
        const memoryUsagePercent = memoryTotal > 0 ? (memoryTotal - memoryFree) / memoryTotal * 100 : 0;
        return {
            host: {
                cpuPercent: this.sampleCpu(),
                cpuCores: os.cpus().length,
                loadAverage: os.loadavg(),
                memoryTotalBytes: memoryTotal,
                memoryUsedBytes: memoryTotal - memoryFree,
                memoryFreeBytes: memoryFree,
                memoryUsagePercent: Number(memoryUsagePercent.toFixed(2)),
                uptimeSeconds: os.uptime(),
            },
            process: {
                memoryRssBytes: usage.rss,
                heapUsedBytes: usage.heapUsed,
                heapTotalBytes: usage.heapTotal,
                uptimeSeconds: process.uptime(),
                eventLoopLagMs: Number((this.eventLoopDelay.max / 1e6).toFixed(2)),
            },
            ...(container ? { container } : {}),
            disk: {
                totalBytes: diskTotal,
                usedBytes: diskTotal - diskAvailable,
                availableBytes: diskAvailable,
                usagePercent: Number(diskUsagePercent.toFixed(2)),
            },
        };
    }

    private async measure(name: string, probe: () => Promise<ProbeResult>): Promise<void> {
        const checkedAt = new Date().toISOString();
        const startedAt = performance.now();
        let result: ProbeResult;
        try {
            result = await probe();
        } catch {
            result = { name, status: 'major_outage', message: 'Health check failed' };
        }
        const latencyMs = Number((performance.now() - startedAt).toFixed(2));
        const snapshot: ServiceSnapshot = {
            ...result,
            checkedAt,
            ...(result.latencyMs === undefined ? { latencyMs } : {}),
        };
        this.services.set(name, snapshot);
        await this.handleTransition(name, snapshot);
    }

    private async handleTransition(name: string, current: ServiceSnapshot): Promise<void> {
        const previous = this.lastChecked.get(name);
        this.lastChecked.set(name, current.status);
        if (current.status === 'not_configured' || previous === current.status) return;

        if (current.status === 'operational' && previous !== undefined && previous !== 'not_configured') {
            const startedAt = this.incidentStartedAt.get(name);
            const durationMs = startedAt === undefined ? undefined : Date.now() - startedAt;
            this.incidentStartedAt.delete(name);
            await this.logs.record('incident', 'info', 'infrastructure.service_recovered', {
                service: name, previousStatus: previous, status: current.status,
                ...(durationMs === undefined ? {} : { durationMs }), latencyMs: current.latencyMs,
            }, 'Infrastructure service recovered');
            Sentry.withScope((scope:any) => {
                scope.setTag('monitoring.type', 'infrastructure');
                scope.setTag('service', name);
                scope.setLevel('info');
                Sentry.captureMessage(`Infrastructure service recovered: ${name}`);
            });
            return;
        }

        if (current.status !== 'operational') {
            if (previous === undefined || previous === 'operational' || previous === 'not_configured') {
                this.incidentStartedAt.set(name, Date.now());
            }
            await this.logs.record('incident', current.status === 'major_outage' ? 'error' : 'warn',
                'infrastructure.service_disruption', {
                    service: name, previousStatus: previous ?? 'unknown', status: current.status,
                    latencyMs: current.latencyMs, usagePercent: current.usagePercent, message: current.message,
                    ...(current.smtpDiagnostics ? { smtpDiagnostics: current.smtpDiagnostics } : {}),
                }, 'Infrastructure service disruption detected');
            Sentry.withScope((scope:any) => {
                scope.setTag('monitoring.type', 'infrastructure');
                scope.setTag('service', name);
                scope.setTag('service.status', current.status);
                scope.setLevel(current.status === 'major_outage' ? 'error' : 'warning');
                Sentry.captureMessage(`Infrastructure service disruption: ${name} (${current.status})`);
            });
        }
    }

    private async checkExternalServices(): Promise<void> {
        const now = Date.now();
        if (now - this.lastExternalCheckAt < this.externalIntervalMs) return;
        this.lastExternalCheckAt = now;

        const notificationProvider = this.config.get<string>('NOTIFICATION_PROVIDER', 'mock');
        if (notificationProvider === 'smtp' || notificationProvider === 'brevo-smtp') {
            await this.measure('smtp', async () => {
                let transporter: ReturnType<typeof nodemailer.createTransport> | undefined;
                try {
                    transporter = nodemailer.createTransport({
                        host: this.config.getOrThrow<string>('SMTP_HOST'),
                        port: this.config.get<number>('SMTP_PORT', 587),
                        secure: this.config.get<boolean>('SMTP_SECURE', false),
                        requireTLS: this.config.get<boolean>('SMTP_REQUIRE_TLS', true),
                        auth: {
                            user: this.config.getOrThrow<string>('SMTP_USER'),
                            pass: this.config.getOrThrow<string>('SMTP_PASS'),
                        },
                        connectionTimeout: this.config.get<number>('SMTP_CONNECTION_TIMEOUT_MS', 10000),
                        greetingTimeout: this.config.get<number>('SMTP_GREETING_TIMEOUT_MS', 10000),
                        socketTimeout: this.config.get<number>('SMTP_SOCKET_TIMEOUT_MS', 20000),
                    });
                    await transporter.verify();
                    this.smtpConsecutiveFailures = 0;
                    return { name: 'smtp', status: 'operational' };
                } catch (error) {
                    this.smtpConsecutiveFailures += 1;
                    const failure = classifySmtpProbeFailure(error, this.smtpConsecutiveFailures);
                    return {
                        name: 'smtp',
                        status: failure.status,
                        message: failure.message,
                        smtpDiagnostics: failure.diagnostics,
                    };
                } finally {
                    transporter?.close();
                }
            });
        } else {
            this.smtpConsecutiveFailures = 0;
            await this.measure('smtp', async () => ({
                name: 'smtp', status: 'not_configured', message: 'SMTP provider is not active',
            }));
        }

        // Payment and SMS adapters are currently mock implementations; do not report them as healthy external services.
        await this.measure('payment_gateway', async () => ({
            name: 'payment_gateway', status: 'not_configured', message: 'No live payment gateway health probe is configured',
        }));
        await this.measure('sms_provider', async () => ({
            name: 'sms_provider', status: 'not_configured', message: 'SMS delivery currently uses a mock adapter',
        }));
    }

    async checkAll(): Promise<void> {
        if (this.checking) return;
        this.checking = true;
        try {
            const metrics = await this.sampleResources();
            this.latestMetrics = metrics;

            await Promise.all([
                this.measure('mongodb', async () => {
                    const db = this.mongo.db;
                    if (this.mongo.readyState !== 1 || !db) {
                        return { name: 'mongodb', status: 'major_outage', message: 'MongoDB connection is not ready' };
                    }
                    await db.admin().ping();
                    return { name: 'mongodb', status: 'operational' };
                }),
                this.measure('redis', async () => {
                    if (this.redis.status !== 'ready') {
                        return { name: 'redis', status: 'major_outage', message: 'Redis connection is not ready' };
                    }
                    const response = await this.redis.ping();
                    return response === 'PONG'
                        ? { name: 'redis', status: 'operational' }
                        : { name: 'redis', status: 'major_outage', message: 'Unexpected Redis ping response' };
                }),
                this.measure('api', async () => ({ name: 'api', status: 'operational' })),
                this.measure('disk', async () => ({
                    name: 'disk',
                    status: this.classify(metrics.disk.usagePercent, this.degradedDiskPercent, this.outageDiskPercent),
                    usagePercent: metrics.disk.usagePercent,
                    message: 'Filesystem containing process working directory',
                })),
                this.measure('host_memory', async () => ({
                    name: 'host_memory',
                    status: this.classify(metrics.host.memoryUsagePercent, this.degradedMemoryPercent, this.outageMemoryPercent),
                    usagePercent: metrics.host.memoryUsagePercent,
                })),
                this.measure('host_cpu', async () => ({
                    name: 'host_cpu',
                    status: this.classify(metrics.host.cpuPercent, this.degradedCpuPercent, this.outageCpuPercent),
                    usagePercent: metrics.host.cpuPercent,
                })),
                ...(metrics.container ? [this.measure('container_memory', async () => ({
                    name: 'container_memory',
                    status: this.classify(metrics.container!.memoryUsagePercent, this.degradedMemoryPercent, this.outageMemoryPercent),
                    usagePercent: metrics.container!.memoryUsagePercent,
                }))] : []),
            ]);
            await this.checkExternalServices();
            this.eventLoopDelay.reset();
            const sample = {
                schemaVersion: 1,
                instanceId: this.instanceId,
                observedAt: new Date().toISOString(),
                intervalMs: this.intervalMs,
                overallStatus: this.getOverallStatus(),
                services: [...this.services.values()],
                resources: metrics,
            };
            await this.logs.recordMonitoringSample(sample);

            if (this.config.get<boolean>('INFRA_METRICS_TO_SENTRY', true)) {
                const attributes: Record<string, string | number | boolean> = {
                    'infra.status': sample.overallStatus,
                    'infra.host.cpu_percent': metrics.host.cpuPercent,
                    'infra.host.memory_percent': metrics.host.memoryUsagePercent,
                    'infra.host.memory_used_bytes': metrics.host.memoryUsedBytes,
                    'infra.host.memory_total_bytes': metrics.host.memoryTotalBytes,
                    'infra.host.cpu_cores': metrics.host.cpuCores,
                    'infra.disk.usage_percent': metrics.disk.usagePercent,
                    'infra.process.rss_bytes': metrics.process.memoryRssBytes,
                    'infra.process.event_loop_lag_ms': metrics.process.eventLoopLagMs,
                };
                if (metrics.container) {
                    attributes['infra.container.memory_percent'] = metrics.container.memoryUsagePercent;
                    attributes['infra.container.memory_limit_bytes'] = metrics.container.memoryLimitBytes;
                }
                for (const service of sample.services) {
                    attributes[`infra.service.${service.name}.status`] = service.status;
                    if (service.latencyMs !== undefined) {
                        attributes[`infra.service.${service.name}.latency_ms`] = service.latencyMs;
                    }
                }
                Sentry.startSpan({
                    name: 'infrastructure.monitoring.sample',
                    op: 'infrastructure.monitoring',
                    attributes,
                }, () => undefined);
            }
            this.updatedAt = new Date().toISOString();
        } finally {
            this.checking = false;
        }
    }

    private getOverallStatus(): ServiceState {
        const states = [...this.services.values()].filter((item) => item.status !== 'not_configured');
        return states.some((service) => service.status === 'major_outage') ? 'major_outage'
            : states.some((service) => service.status === 'degraded_performance') ? 'degraded_performance'
                : 'operational';
    }

    getStatus() {
        return {
            status: this.getOverallStatus(),
            updatedAt: this.updatedAt ?? null,
            // The public status endpoint exposes service health, not internal SMTP
            // diagnostics or provider/authentication failure details.
            services: [...this.services.values()].map((service) => {
                if (service.name !== 'smtp' || service.status === 'operational'
                    || service.status === 'not_configured') return service;
                const publicService = { ...service };
                delete publicService.smtpDiagnostics;
                return { ...publicService, message: 'SMTP health check failed' };
            }),
        };
    }

    async getLoadTestSample() {
        const measure = async (probe: () => Promise<unknown>): Promise<number | null> => {
            const startedAt = performance.now();
            try {
                await probe();
                return Number((performance.now() - startedAt).toFixed(3));
            } catch {
                return null;
            }
        };

        const mongoPingLatencyMs = await measure(async () => {
            const db = this.mongo.db;
            if (this.mongo.readyState !== 1 || !db) throw new Error('MongoDB is not ready');
            await db.admin().ping();
        });
        const redisPingLatencyMs = await measure(async () => {
            if (this.redis.status !== 'ready') throw new Error('Redis is not ready');
            const response = await this.redis.ping();
            if (response !== 'PONG') throw new Error('Redis returned an invalid ping response');
        });
        const eventLoopLagP95Ms = Number((this.loadTestEventLoopDelay.percentile(95) / 1e6).toFixed(3));
        this.loadTestEventLoopDelay.reset();
        const usage = process.memoryUsage();
        const container = await this.readContainerMemory();

        return {
            sampledAt: new Date().toISOString(),
            process: {
                eventLoopLagP95Ms,
                memoryRssBytes: usage.rss,
                heapUsedBytes: usage.heapUsed,
            },
            container: container ? {
                memoryLimitBytes: container.memoryLimitBytes,
                memoryUsedBytes: container.memoryUsedBytes,
                memoryUsagePercent: container.memoryUsagePercent,
            } : null,
            dependencies: {
                mongoPingLatencyMs,
                redisPingLatencyMs,
            },
        };
    }

    getMetrics() {
        return {
            updatedAt: this.updatedAt ?? null,
            resources: this.latestMetrics ?? null,
        };
    }
}
