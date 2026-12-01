import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import * as Sentry from '@sentry/nestjs';
import type { Connection } from 'mongoose';
import type Redis from 'ioredis';
import { statfs } from 'node:fs/promises';
import { StructuredLogService } from './StructuredLog.service.js';

export type ServiceState = 'operational' | 'degraded_performance' | 'major_outage';
type ServiceSnapshot = {
    name: string;
    status: ServiceState;
    checkedAt: string;
    latencyMs?: number;
    usagePercent?: number;
    message?: string;
};
type ProbeResult = Omit<ServiceSnapshot, 'checkedAt'>;

@Injectable()
export class InfrastructureStatusService implements OnModuleInit, OnModuleDestroy {
    private readonly services = new Map<string, ServiceSnapshot>();
    private readonly lastChecked = new Map<string, ServiceState>();
    private readonly incidentStartedAt = new Map<string, number>();
    private timer?: ReturnType<typeof setInterval>;
    private checking = false;
    private updatedAt?: string;
    private readonly intervalMs: number;
    private readonly degradedDiskPercent: number;
    private readonly outageDiskPercent: number;

    constructor(
        private readonly config: ConfigService,
        @InjectConnection() private readonly mongo: Connection,
        @Inject('REDIS_CLIENT') private readonly redis: Redis,
        private readonly logs: StructuredLogService,
    ) {
        this.intervalMs = this.config.get<number>('INFRA_MONITOR_INTERVAL_MS') ?? 30000;
        this.degradedDiskPercent = this.config.get<number>('INFRA_DISK_DEGRADED_PERCENT') ?? 85;
        this.outageDiskPercent = this.config.get<number>('INFRA_DISK_OUTAGE_PERCENT') ?? 95;
    }

    onModuleInit(): void {
        void this.checkAll();
        this.timer = setInterval(() => void this.checkAll(), this.intervalMs);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    private async measure(name: string, probe: () => Promise<ProbeResult>): Promise<void> {
        const checkedAt = new Date().toISOString();
        const startedAt = performance.now();
        let result: ProbeResult;
        try {
            result = await probe();
        } catch {
            // Never expose raw driver errors: they may contain connection strings or credentials.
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
        if (previous === current.status) return;

        if (current.status === 'operational' && previous !== undefined) {
            const startedAt = this.incidentStartedAt.get(name);
            const durationMs = startedAt === undefined ? undefined : Date.now() - startedAt;
            this.incidentStartedAt.delete(name);
            await this.logs.record('incident', 'info', 'infrastructure.service_recovered', {
                service: name,
                previousStatus: previous,
                status: current.status,
                ...(durationMs === undefined ? {} : { durationMs }),
                latencyMs: current.latencyMs,
            }, 'Infrastructure service recovered');
            Sentry.withScope((scope) => {
                scope.setTag('monitoring.type', 'infrastructure');
                scope.setTag('service', name);
                scope.setLevel('info');
                Sentry.captureMessage(`Infrastructure service recovered: ${name}`);
            });
            return;
        }

        if (current.status !== 'operational') {
            if (previous === undefined || previous === 'operational') {
                this.incidentStartedAt.set(name, Date.now());
            }
            await this.logs.record('incident', current.status === 'major_outage' ? 'error' : 'warn',
                'infrastructure.service_disruption', {
                    service: name,
                    previousStatus: previous ?? 'unknown',
                    status: current.status,
                    latencyMs: current.latencyMs,
                    usagePercent: current.usagePercent,
                    message: current.message,
                }, 'Infrastructure service disruption detected');
            Sentry.withScope((scope) => {
                scope.setTag('monitoring.type', 'infrastructure');
                scope.setTag('service', name);
                scope.setTag('service.status', current.status);
                scope.setLevel(current.status === 'major_outage' ? 'error' : 'warning');
                Sentry.captureMessage(`Infrastructure service disruption: ${name} (${current.status})`);
            });
        }
    }

    async checkAll(): Promise<void> {
        if (this.checking) return;
        this.checking = true;
        try {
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
                this.measure('disk', async () => {
                    const disk = await statfs(process.cwd());
                    const total = disk.blocks * disk.bsize;
                    const available = disk.bavail * disk.bsize;
                    const usagePercent = total > 0 ? ((total - available) / total) * 100 : 0;
                    return {
                        name: 'disk',
                        status: usagePercent >= this.outageDiskPercent
                            ? 'major_outage'
                            : usagePercent >= this.degradedDiskPercent ? 'degraded_performance' : 'operational',
                        message: 'Disk capacity threshold check',
                        usagePercent: Number(usagePercent.toFixed(1)),
                    };
                }),
            ]);
            this.updatedAt = new Date().toISOString();
        } finally {
            this.checking = false;
        }
    }

    getStatus() {
        const services = [...this.services.values()];
        const status: ServiceState = services.some((service) => service.status === 'major_outage')
            ? 'major_outage'
            : services.some((service) => service.status === 'degraded_performance')
                ? 'degraded_performance'
                : 'operational';
        return {
            status: services.length === 0 ? 'degraded_performance' : status,
            updatedAt: this.updatedAt ?? null,
            services,
        };
    }
}
