import test from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StructuredLogService } from '../src/Shared/Monitoring/StructuredLog.service.ts';

const enabled = Boolean(process.env.REDIS_URL);

async function connectRedis() {
    const client = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
    });
    try {
        await client.connect();
        return client;
    } catch (error) {
        client.disconnect();
        throw error;
    }
}

function createService(redis, prefix, directory, errors) {
    const service = new StructuredLogService(
        { log() {}, warn() {}, error(record) { errors.push(record); }, debug() {} },
        { get: () => ({}) },
        { get: (key) => key === 'INFRA_MONITORING_REDIS_PREFIX' ? prefix
            : key === 'INFRA_MONITOR_QUEUE_CAPACITY' ? 256 : undefined },
        redis,
    );
    service.directory = path.join(directory, 'logs');
    service.slowStatsPath = path.join(service.directory, 'slow-operations-stats.json');
    service.monitoringEvidencePath = path.join(service.directory, 'monitoring-evidence.jsonl');
    service.monitoringIndexDirectory = path.join(service.directory, 'monitoring-index');
    return service;
}

test('load: concurrent replicas commit every accepted sample once and rebuild valid projections', {
    skip: !enabled,
    timeout: 60000,
}, async () => {
    const prefix = 'load-' + randomUUID();
    const root = await mkdtemp(path.join(os.tmpdir(), 'o-api-monitoring-load-'));
    const errors = [];
    const clients = await Promise.all(Array.from({ length: 4 }, () => connectRedis()));
    const services = clients.map((client, index) =>
        createService(client, prefix, path.join(root, 'replica-' + index), errors));

    try {
        await Promise.all(Array.from({ length: 4 }, (_, replica) =>
            mkdir(path.join(root, 'replica-' + replica), { recursive: true })));

        const accepted = 4 * 50;
        const memoryBefore = process.memoryUsage();
        await Promise.all(services.map(async (service, replica) => {
            await Promise.all(Array.from({ length: 50 }, (_, sampleIndex) =>
                service.recordMonitoringSample({
                    sampleOwner: 'replica-' + replica,
                    sampleIndex,
                    observedAt: new Date().toISOString(),
                    overallStatus: 'healthy',
                    resources: { host: { cpuPercent: replica * 10 + sampleIndex / 10 } },
                })));
            await service.monitoringWriteQueue;
        }));

        const streamKey = services[0].monitoringStreamKey;
        const entries = await clients[0].xrange(streamKey, '-', '+');
        assert.equal(entries.length, accepted, JSON.stringify(errors));
        assert.deepEqual(
            entries.map((entry) => Number(entry[1][entry[1].indexOf('sequence') + 1])),
            Array.from({ length: accepted }, (_, index) => index + 1),
        );

        const records = entries.map((entry) => {
            const fields = entry[1];
            return JSON.parse(fields[fields.indexOf('record') + 1]);
        });
        for (let index = 1; index < records.length; index += 1) {
            assert.equal(records[index].previousHash, records[index - 1].hash,
                'hash chain must remain continuous under concurrent replica writes');
        }
        assert.equal(new Set(records.map((record) => record.hash)).size, accepted);
        assert.equal(new Set(records.map((record) => record.sample.sampleOwner)).size, 4);

        await Promise.all(services.map((service) => service.getMonitoringEvidence(20, '24h', '1h', true)));
        for (const service of services) {
            const lines = (await readFile(service.monitoringEvidencePath, 'utf8')).trim().split(/\r?\n/);
            assert.equal(lines.length, accepted, 'each replica must rebuild the complete local projection');
            assert.deepEqual(lines.map((line) => JSON.parse(line).sequence),
                Array.from({ length: accepted }, (_, index) => index + 1));
            assert.equal(service.monitoringQueueDepth, 0, 'write queue must drain after load');
            assert.ok(service.monitoringQueueDepth <= service.monitoringQueueCapacity);
        }

        const memoryAfter = process.memoryUsage();
        assert.ok(memoryAfter.rss > 0 && memoryAfter.heapUsed > 0);
        assert.equal(errors.filter((item) => item.event === 'monitoring_evidence_write_failed').length, 0);
        assert.equal(await clients[0].get(services[0].monitoringSequenceKey), String(accepted));
        // Keep memory measurements in the test output for CI trend inspection without
        // making a platform-dependent RSS threshold a flaky pass/fail condition.
        console.log('[monitoring-load]', JSON.stringify({
            acceptedSamples: accepted,
            replicas: services.length,
            rssDeltaBytes: memoryAfter.rss - memoryBefore.rss,
            heapDeltaBytes: memoryAfter.heapUsed - memoryBefore.heapUsed,
        }));
    } finally {
        const keys = await clients[0].keys(prefix + ':*');
        if (keys.length) await clients[0].del(...keys);
        await Promise.all(clients.map((client) => client.quit()));
        await rm(root, { recursive: true, force: true });
    }
});

test('recovery: service resumes committing after Redis reconnects and never writes unfenced evidence', {
    skip: !enabled,
    timeout: 15000,
}, async () => {
    const prefix = 'recovery-' + randomUUID();
    const root = await mkdtemp(path.join(os.tmpdir(), 'o-api-monitoring-recovery-'));
    const redis = await connectRedis();
    const errors = [];
    const service = createService(redis, prefix, root, errors);
    let activeRedis = redis;

    try {
        redis.disconnect();
        await service.recordMonitoringSample({ sampleOwner: 'during-outage' });
        await service.monitoringWriteQueue;
        assert.ok(errors.some((item) => item.event === 'monitoring_evidence_write_failed'),
            'Redis outage must be explicitly reported');
        assert.equal(service.monitoringQueueDepth, 0);

        // Model production recovery by replacing the dead connection with a fresh client.
        activeRedis = await connectRedis();
        service.redis = activeRedis;
        await service.recordMonitoringSample({
            sampleOwner: 'after-recovery',
            observedAt: new Date().toISOString(),
            overallStatus: 'healthy',
        });
        await service.monitoringWriteQueue;

        const entries = await activeRedis.xrange(service.monitoringStreamKey, '-', '+');
        assert.equal(entries.length, 1, 'only the post-recovery sample may be committed');
        const record = JSON.parse(entries[0][1][entries[0][1].indexOf('record') + 1]);
        assert.equal(record.sample.sampleOwner, 'after-recovery');
        assert.equal(record.sequence, 1);
        assert.equal(await activeRedis.get(service.monitoringSequenceKey), '1');
    } finally {
        // Use a fresh connection for cleanup: the tested client is deliberately
        // disconnected during the outage scenario and must remain so until recovery.
        const keys = await activeRedis.keys(prefix + ':*');
        if (keys.length) await activeRedis.del(...keys);
        await activeRedis.quit();
        if (activeRedis !== redis) redis.disconnect();
        await rm(root, { recursive: true, force: true });
    }
});
