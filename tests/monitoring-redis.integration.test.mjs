import test from 'node:test';
import assert from 'node:assert/strict';
import Redis from 'ioredis';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StructuredLogService } from '../src/Shared/Monitoring/StructuredLog.service.ts';

const enabled = Boolean(process.env.REDIS_URL);

async function withStageTimeout(promise, stage, timeoutMs = 4000) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Monitoring integration stage timed out: ' + stage)), timeoutMs);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
const acquireScript = "if redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX') then return redis.call('incr', KEYS[2]) else return 0 end";
const assertScript = "if redis.call('get', KEYS[1]) == ARGV[1] and tonumber(redis.call('get', KEYS[2])) == tonumber(ARGV[2]) then return 1 else return 0 end";
const appendScript = "if redis.call('get', KEYS[1]) ~= ARGV[1] or tonumber(redis.call('get', KEYS[2])) ~= tonumber(ARGV[2]) then return redis.error_reply('STALE_FENCING_TOKEN') end; return redis.call('xadd', KEYS[3], '*', 'fence', ARGV[2], 'payload', ARGV[3])";

async function createConnectedRedis() {
    const redis = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
    });
    try {
        await redis.connect();
        return redis;
    } catch (error) {
        redis.disconnect();
        throw error;
    }
}

test('real Redis atomically allocates unique increasing fencing generations', { skip: !enabled }, async () => {
    const redis = await createConnectedRedis();
    const suffix = randomUUID();
    const lockKey = `test:monitoring:${suffix}:lock`;
    const fenceKey = `test:monitoring:${suffix}:fence`;
    try {
        const results = await Promise.all(Array.from({ length: 32 }, async () => {
            const token = randomUUID();
            for (;;) {
                const fence = Number(await redis.eval(acquireScript, 2, lockKey, fenceKey, token, '5000'));
                if (fence > 0) {
                    await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end; return 0", 1, lockKey, token);
                    return fence;
                }
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
        }));
        assert.equal(new Set(results).size, 32);
        assert.deepEqual([...results].sort((a, b) => a - b), Array.from({ length: 32 }, (_, index) => index + 1));
    } finally {
        await redis.del(lockKey, fenceKey);
        await redis.quit();
    }
});

test('real Redis rejects stale fenced append after lease expiry and reacquisition', { skip: !enabled }, async () => {
    const redis = await createConnectedRedis();
    const suffix = randomUUID();
    const lockKey = `test:monitoring:${suffix}:lock`;
    const fenceKey = `test:monitoring:${suffix}:fence`;
    const streamKey = `test:monitoring:${suffix}:stream`;
    const oldToken = randomUUID();
    const newToken = randomUUID();
    try {
        const oldFence = Number(await redis.eval(acquireScript, 2, lockKey, fenceKey, oldToken, '100'));
        assert.ok(oldFence > 0);
        await redis.pexpire(lockKey, 1);
        await new Promise((resolve) => setTimeout(resolve, 10));
        const newFence = Number(await redis.eval(acquireScript, 2, lockKey, fenceKey, newToken, '5000'));
        assert.ok(newFence > oldFence);
        await assert.rejects(
            redis.eval(appendScript, 3, lockKey, fenceKey, streamKey, oldToken, String(oldFence), 'stale'),
            /STALE_FENCING_TOKEN/,
        );
        await redis.eval(appendScript, 3, lockKey, fenceKey, streamKey, newToken, String(newFence), 'current');
        const entries = await redis.xrange(streamKey, '-', '+');
        assert.equal(entries.length, 1);
        assert.equal(entries[0][1][3], 'current');
    } finally {
        await redis.del(lockKey, fenceKey, streamKey);
        await redis.quit();
    }
});


test('production service commits to Redis Stream and replays projections idempotently', { skip: !enabled, timeout: 15000 }, async () => {
    const redis = await createConnectedRedis();
    const previousCwd = process.cwd();
    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'o-api-monitoring-'));
    const prefix = `test-${randomUUID()}`;
    const configValues = new Map([
        ['INFRA_MONITORING_REDIS_PREFIX', prefix],
        ['INFRA_MONITOR_QUEUE_CAPACITY', 10],
    ]);
    process.chdir(tempDirectory);
    const serviceErrors = [];
    const service = new StructuredLogService(
        { log() {}, warn() {}, error(record) { serviceErrors.push(record); }, debug() {} },
        { get: () => ({}) },
        { get: (key) => configValues.get(key) },
        redis,
    );

    try {
        await withStageTimeout(service.recordMonitoringSample({
            observedAt: new Date().toISOString(),
            overallStatus: 'healthy',
            resources: { host: { cpuPercent: 12.5 } },
        }), 'initial sample submission');
        await withStageTimeout(service.monitoringWriteQueue, 'initial Redis commit and projection');

        const streamKey = service.monitoringStreamKey;
        const sequenceKey = service.monitoringSequenceKey;
        const hashKey = service.monitoringHashKey;
        const lockKey = service.monitoringLockKey;
        const fenceKey = service.monitoringFenceKey;
        assert.equal(await redis.xlen(streamKey), 1, JSON.stringify(serviceErrors));

        // Simulate a process crash immediately after the Redis commit: add a
        // valid committed entry and advance stream metadata, but do not project it.
        const sequence = Number(await redis.get(sequenceKey)) + 1;
        const previousHash = await redis.get(hashKey);
        const unsigned = {
            schemaVersion: 1,
            sequence,
            previousHash,
            recordedAt: new Date().toISOString(),
            sample: { observedAt: new Date().toISOString(), overallStatus: 'degraded' },
        };
        const hash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
        const record = JSON.stringify({ ...unsigned, hash });
        await redis.multi()
            .xadd(streamKey, '*', 'sequence', String(sequence), 'hash', hash, 'record', record)
            .set(sequenceKey, String(sequence))
            .set(hashKey, hash)
            .exec();

        await withStageTimeout(service.withMonitoringFileLock(() => service.projectMonitoringStream()), 'crash replay projection');
        const evidencePath = path.join(tempDirectory, 'logs', 'monitoring-evidence.jsonl');
        const firstProjection = (await readFile(evidencePath, 'utf8')).trim().split(/\r?\n/);
        assert.equal(firstProjection.length, 2);

        // Re-running the projector must not duplicate already checkpointed records.
        await withStageTimeout(service.withMonitoringFileLock(() => service.projectMonitoringStream()), 'idempotent replay projection');
        const secondProjection = (await readFile(evidencePath, 'utf8')).trim().split(/\r?\n/);
        assert.equal(secondProjection.length, 2);
        const projectionCheckpoint = JSON.parse(await readFile(path.join(tempDirectory, 'logs', 'monitoring-index', 'checkpoint.json'), 'utf8'));
        assert.equal(projectionCheckpoint.streamId, (await redis.xrange(streamKey, '-', '+')).at(-1)[0]);

        // Simulate an older replica appending a valid legacy JSONL record while
        // sharing the distributed lock, before that record exists in the stream.
        const legacySequence = Number(await redis.get(sequenceKey)) + 1;
        const legacyPreviousHash = await redis.get(hashKey);
        const legacyUnsigned = {
            schemaVersion: 1,
            sequence: legacySequence,
            previousHash: legacyPreviousHash,
            recordedAt: new Date().toISOString(),
            sample: { observedAt: new Date().toISOString(), overallStatus: 'legacy' },
        };
        const legacyHash = createHash('sha256').update(JSON.stringify(legacyUnsigned)).digest('hex');
        await appendFile(evidencePath, JSON.stringify({ ...legacyUnsigned, hash: legacyHash }) + '\n', 'utf8');
        await withStageTimeout(service.withMonitoringFileLock(() => service.projectMonitoringStream()), 'legacy-tail import projection');
        assert.equal(await redis.xlen(streamKey), 3);
        assert.equal((await readFile(evidencePath, 'utf8')).trim().split(/\r?\n/).length, 3);

        // A torn final append is discarded and replayed from the authoritative stream.
        await appendFile(evidencePath, '{"schemaVersion":', 'utf8');
        await withStageTimeout(service.withMonitoringFileLock(() => service.projectMonitoringStream()), 'torn-tail recovery projection');
        const recoveredProjection = (await readFile(evidencePath, 'utf8')).trim().split(/\r?\n/);
        assert.equal(recoveredProjection.length, 3);

        const history = await withStageTimeout(service.getMonitoringEvidence(10, '24h', '1h', true), 'history verification');
        assert.equal(history.integrity.status, 'verified');
        assert.equal(history.pagination.returnedSamples, 3);

        // A missing/truncated authoritative stream must fail closed, never
        // silently present a partial JSONL projection as complete evidence.
        await redis.del(streamKey);
        await assert.rejects(
            () => withStageTimeout(service.withMonitoringFileLock(() => service.ensureMonitoringStreamState()), 'stream-loss fail-closed check'),
            /MONITORING_STREAM_STATE_MISMATCH/,
        );

        await redis.del(
            lockKey, fenceKey, streamKey, sequenceKey, hashKey,
        );
    } finally {
        const testKeys = await redis.keys(`${prefix}:*`);
        if (testKeys.length) await redis.del(...testKeys);
        process.chdir(previousCwd);
        await rm(tempDirectory, { recursive: true, force: true });
        await redis.quit();
    }
});


test('independent service instances serialize concurrent commits through the shared Redis lock', { skip: !enabled, timeout: 15000 }, async () => {
    const redisA = await createConnectedRedis();
    const redisB = await createConnectedRedis();
    const previousCwd = process.cwd();
    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'o-api-monitoring-multi-'));
    const prefix = 'multi-' + randomUUID();
    const config = { get: (key) => key === 'INFRA_MONITORING_REDIS_PREFIX' ? prefix : undefined };
    process.chdir(tempDirectory);
    const serviceErrors = [];
    const makeService = (redis) => new StructuredLogService(
        { log() {}, warn() {}, error(record) { serviceErrors.push(record); }, debug() {} },
        { get: () => ({}) },
        config,
        redis,
    );
    const serviceA = makeService(redisA);
    const serviceB = makeService(redisB);
    // Each replica has its own local projection directory, as in separate containers.
    const replicaBDirectory = path.join(tempDirectory, 'replica-b', 'logs');
    serviceB.directory = replicaBDirectory;
    serviceB.slowStatsPath = path.join(replicaBDirectory, 'slow-operations-stats.json');
    serviceB.monitoringEvidencePath = path.join(replicaBDirectory, 'monitoring-evidence.jsonl');
    serviceB.monitoringIndexDirectory = path.join(replicaBDirectory, 'monitoring-index');

    try {
        await Promise.all([
            serviceA.recordMonitoringSample({ sampleOwner: 'replica-a', resources: { host: { cpuPercent: 10 } } }),
            serviceB.recordMonitoringSample({ sampleOwner: 'replica-b', resources: { host: { cpuPercent: 20 } } }),
        ]);
        await Promise.all([serviceA.monitoringWriteQueue, serviceB.monitoringWriteQueue]);

        const entries = await redisA.xrange(serviceA.monitoringStreamKey, '-', '+');
        assert.equal(entries.length, 2, JSON.stringify(serviceErrors));
        // Each replica catches up its own local projection on a history read.
        await serviceA.getMonitoringEvidence(10, '24h', '1h', true);
        await serviceB.getMonitoringEvidence(10, '24h', '1h', true);
        const evidencePath = path.join(tempDirectory, 'logs', 'monitoring-evidence.jsonl');
        const replicaAEvidence = (await readFile(evidencePath, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
        const replicaBEvidence = (await readFile(serviceB.monitoringEvidencePath, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
        for (const records of [replicaAEvidence, replicaBEvidence]) {
            assert.equal(records.length, 2);
            assert.deepEqual(records.map((record) => record.sequence), [1, 2]);
            assert.equal(records[1].previousHash, records[0].hash);
            assert.deepEqual([...new Set(records.map((record) => record.sample.sampleOwner))].sort(), ['replica-a', 'replica-b']);
        }
    } finally {
        const testKeys = await redisA.keys(prefix + ':*');
        if (testKeys.length) await redisA.del(...testKeys);
        process.chdir(previousCwd);
        await rm(tempDirectory, { recursive: true, force: true });
        await Promise.all([redisA.quit(), redisB.quit()]);
    }
});

test('monitoring sample submission stays non-blocking when Redis is unavailable', { skip: !enabled, timeout: 5000 }, async () => {
    const redis = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
    });
    const errors = [];
    const service = new StructuredLogService(
        { log() {}, warn() {}, error(record) { errors.push(record); }, debug() {} },
        { get: () => ({}) },
        { get: () => undefined },
        redis,
    );
    const startedAt = Date.now();
    try {
        await service.recordMonitoringSample({ observedAt: new Date().toISOString() });
        assert.ok(Date.now() - startedAt < 1000, 'sample submission must not wait for Redis persistence');
        await service.monitoringWriteQueue;
        assert.ok(errors.some((record) => record.event === 'monitoring_evidence_write_failed'));
    } finally {
        redis.disconnect();
    }
});


test('separate Node processes commit and rebuild independent local projections', { skip: !enabled, timeout: 20000 }, async () => {
    const redis = await createConnectedRedis();
    const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'o-api-monitoring-processes-'));
    const replicaA = path.join(tempDirectory, 'replica-a');
    const replicaB = path.join(tempDirectory, 'replica-b');
    const prefix = 'process-' + randomUUID();
    await Promise.all([mkdir(replicaA, { recursive: true }), mkdir(replicaB, { recursive: true })]);
    const workerPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'monitoring-stream-worker.mjs');
    const tsxLoader = import.meta.resolve('tsx');
    const workerEnv = {
        ...process.env,
        REDIS_URL: process.env.REDIS_URL,
        INFRA_MONITORING_REDIS_PREFIX: prefix,
        MONITORING_TEST_WORKDIR: '',
    };
    const runWorker = (cwd, mode, owner) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--import', tsxLoader, workerPath, mode, owner], {
            // Load tsconfig from the package root; the worker changes directory
            // only after tsx has initialized its TypeScript transform settings.
            cwd: process.cwd(),
            env: { ...workerEnv, MONITORING_TEST_WORKDIR: cwd },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        const timeout = setTimeout(() => {
            child.kill('SIGKILL');
            reject(new Error('Monitoring worker timed out: ' + mode + ' ' + owner + '\\n' + stderr));
        }, 10000);
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        child.once('error', (error) => {
            clearTimeout(timeout);
            reject(error);
        });
        child.once('close', (code) => {
            clearTimeout(timeout);
            if (code === 0) resolve();
            else reject(new Error('Monitoring worker failed (' + code + '): ' + stderr));
        });
    });

    try {
        await Promise.all([
            runWorker(replicaA, 'write', 'process-a'),
            runWorker(replicaB, 'write', 'process-b'),
        ]);
        assert.equal(await redis.xlen(prefix + ':{monitoring-evidence}:stream'), 2);

        // A fresh process in each replica directory must replay the shared stream
        // into its own local JSONL/index projection without duplicating records.
        await Promise.all([
            runWorker(replicaA, 'read', 'process-a'),
            runWorker(replicaB, 'read', 'process-b'),
        ]);
        for (const replica of [replicaA, replicaB]) {
            const records = (await readFile(path.join(replica, 'logs', 'monitoring-evidence.jsonl'), 'utf8'))
                .trim().split(/\r?\n/).map((line) => JSON.parse(line));
            assert.deepEqual(records.map((record) => record.sequence), [1, 2]);
            assert.deepEqual(records.map((record) => record.sample.sampleOwner).sort(), ['process-a', 'process-b']);
        }
    } finally {
        const keys = await redis.keys(prefix + ':*');
        if (keys.length) await redis.del(...keys);
        await redis.quit();
        await rm(tempDirectory, { recursive: true, force: true });
    }
});
