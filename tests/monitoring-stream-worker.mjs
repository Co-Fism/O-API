import Redis from 'ioredis';
import { StructuredLogService } from '../src/Shared/Monitoring/StructuredLog.service.ts';

const [mode, sampleOwner] = process.argv.slice(2);
const workdir = process.env.MONITORING_TEST_WORKDIR;
if (!workdir) throw new Error('MONITORING_TEST_WORKDIR is required');
process.chdir(workdir);
const redis = new Redis(process.env.REDIS_URL);
const config = {
    get(key) {
        if (key === 'INFRA_MONITORING_REDIS_PREFIX') return process.env.INFRA_MONITORING_REDIS_PREFIX;
        if (key === 'INFRA_MONITOR_QUEUE_CAPACITY') return 100;
        return undefined;
    },
};
const service = new StructuredLogService(
    { log() {}, warn() {}, error(record) { process.stderr.write(JSON.stringify(record) + '\\n'); }, debug() {} },
    { get: () => ({}) },
    config,
    redis,
);

try {
    if (mode === 'write') {
        await service.recordMonitoringSample({
            sampleOwner,
            observedAt: new Date().toISOString(),
            resources: { host: { cpuPercent: sampleOwner === 'process-a' ? 10 : 20 } },
        });
        await service.monitoringWriteQueue;
    } else if (mode === 'read') {
        const history = await service.getMonitoringEvidence(10, '24h', '1h', true);
        if (history.pagination.returnedSamples !== 2) {
            throw new Error(`Expected both committed samples in local projection; received ${history.pagination.returnedSamples}`);
        }
    } else {
        throw new Error(`Unsupported worker mode: ${mode}`);
    }
} finally {
    await redis.quit();
}
