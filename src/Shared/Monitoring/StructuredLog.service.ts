import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Logger } from 'nestjs-pino';
import { appendFile, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { Redis } from 'ioredis';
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
export class StructuredLogService implements OnModuleDestroy {
    private readonly directory = path.join(process.cwd(), 'logs');
    private readonly slowStatsPath = path.join(this.directory, 'slow-operations-stats.json');
    private readonly slowGroups = new Map<string, SlowGroup>();
    private initialized = false;
    private initialization?: Promise<void>;
    private statsWriteQueue: Promise<void> = Promise.resolve();
    private readonly fileWriteQueues = new Map<string, Promise<void>>();
    private monitoringWriteQueue: Promise<void> = Promise.resolve();
    private monitoringQueueDepth = 0;
    private monitoringDroppedSamples = 0;
    private readonly monitoringQueueCapacity: number;
    private readonly monitoringEvidencePath = path.join(this.directory, 'monitoring-evidence.jsonl');
    private readonly monitoringIndexDirectory = path.join(this.directory, 'monitoring-index');
    // All monitoring keys share a Redis Cluster hash tag so Lua scripts remain single-slot.
    private readonly monitoringLockKey: string;
    private readonly monitoringFenceKey: string;
    private readonly monitoringStreamKey: string;
    private readonly monitoringSequenceKey: string;
    private readonly monitoringHashKey: string;
    private readonly monitoringStreamBaseSequenceKey: string;
    private readonly monitoringLockContext = new AsyncLocalStorage<{ token: string; fencingToken: number }>();
    private monitoringIndexReady = false;
    private monitoringIndexBuild?: Promise<void>;
    private readonly monitoringHistoryCache = new Map<string, { expiresAt: number; value: Record<string, unknown> }>();
    private readonly monitoringHistoryInFlight = new Map<string, Promise<Record<string, unknown>>>();
    private readonly monitoringHistoryCacheTtlMs = 30_000;
    private readonly monitoringHistoryMaxBuckets = 100;
    private readonly monitoringHistoryMaxResponseBytes = 128 * 1024;
    private readonly maxFileSizeBytes = 10 * 1024 * 1024;
    private readonly rotatedFileCount = 3;
    private readonly throttleFlushIntervalMs = 30_000;
    private throttleAggregate: { count: number; firstAt: string; lastAt: string } | undefined;
    private throttleFlushTimer: ReturnType<typeof setTimeout> | undefined;
    private throttleFlushInFlight: Promise<void> | undefined;
    private throttleShutdown = false;

    constructor(
        private readonly logger: Logger,
        private readonly requestContext: RequestContextService,
        private readonly config: ConfigService,
        @Inject('REDIS_CLIENT') private readonly redis: Redis,
    ) {
        const configuredPrefix = this.config.get<string>('INFRA_MONITORING_REDIS_PREFIX') ?? 'o-api';
        const prefix = configuredPrefix.replace(/[^a-zA-Z0-9:_-]/g, '-').replace(/-+/g, '-').slice(0, 80) || 'o-api';
        // Preserve the pre-stream lock names so old and new replicas coordinate
        // during a rolling deployment. Redis Cluster is not supported by the
        // existing lock protocol because its legacy lock/fence keys are untagged.
        this.monitoringLockKey = prefix === 'o-api' ? 'o-api:monitoring:evidence:lock' : `${prefix}:monitoring:evidence:lock`;
        this.monitoringFenceKey = prefix === 'o-api' ? 'o-api:monitoring:evidence:fence' : `${prefix}:monitoring:evidence:fence`;
        this.monitoringStreamKey = `${prefix}:{monitoring-evidence}:stream`;
        this.monitoringSequenceKey = `${prefix}:{monitoring-evidence}:sequence`;
        this.monitoringHashKey = `${prefix}:{monitoring-evidence}:hash`;
        this.monitoringStreamBaseSequenceKey = `${prefix}:{monitoring-evidence}:base-sequence`;
        this.monitoringQueueCapacity = Math.max(1, Math.min(10_000,
            this.config.get<number>('INFRA_MONITOR_QUEUE_CAPACITY') ?? 100));
    }

    /**
     * Redis-backed distributed lock with a monotonically increasing fencing token.
     * Fail closed when Redis is unavailable: filesystem evidence must never fall
     * back to an unfenced multi-replica writer.
     */
    private async withMonitoringFileLock<T>(operation: (fencingToken: number) => Promise<T>): Promise<T> {
        const lockKey = this.monitoringLockKey;
        const fenceKey = this.monitoringFenceKey;
        const token = randomUUID();
        const leaseMs = 60_000;
        const waitDeadline = Date.now() + 30_000;
        let fencingToken = 0;
        let acquired = false;

        while (!acquired) {
            // Lock acquisition and fencing generation must be one Redis transaction.
            // A process can never own a lease without its corresponding generation.
            const acquireScript = "if redis.call('set', KEYS[1], ARGV[1], 'PX', ARGV[2], 'NX') then return redis.call('incr', KEYS[2]) else return 0 end";
            const acquiredFence = await this.redis.eval(acquireScript, 2, lockKey, fenceKey, token, String(leaseMs));
            if (Number(acquiredFence) > 0) {
                fencingToken = Number(acquiredFence);
                acquired = true;
            } else {
                if (Date.now() >= waitDeadline) {
                    throw new Error('Timed out waiting for the Redis monitoring evidence lock');
                }
                await new Promise((resolve) => setTimeout(resolve, 100 + Math.floor(Math.random() * 150)));
            }
        }

        let lockLost = false;
        const renewScript = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";
        const assertScript = "if redis.call('get', KEYS[1]) == ARGV[1] and tonumber(redis.call('get', KEYS[2])) == tonumber(ARGV[2]) then return 1 else return 0 end";
        const releaseScript = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
        const assertOwnership = async (): Promise<void> => {
            if (lockLost) throw new Error('Redis monitoring lock lease was lost; refusing an unfenced evidence write');
            const valid = await this.redis.eval(assertScript, 2, lockKey, fenceKey, token, String(fencingToken));
            if (Number(valid) !== 1) {
                lockLost = true;
                throw new Error('Redis monitoring lock ownership or fencing token is no longer valid');
            }
        };

        const heartbeat = setInterval(() => {
            void this.redis.eval(renewScript, 1, lockKey, token, String(leaseMs))
                .then((renewed) => { if (Number(renewed) !== 1) lockLost = true; })
                .catch(() => { lockLost = true; });
        }, 10_000);
        heartbeat.unref?.();

        try {
            await assertOwnership();
            return await this.monitoringLockContext.run({ token, fencingToken }, () => operation(fencingToken));
        } finally {
            clearInterval(heartbeat);
            await this.redis.eval(releaseScript, 1, lockKey, token);
        }
    }

    private async assertMonitoringLockOwnership(): Promise<void> {
        const lockContext = this.monitoringLockContext.getStore();
        const token = lockContext?.token;
        const fencingToken = lockContext?.fencingToken ?? 0;
        if (!token || fencingToken <= 0) throw new Error('Monitoring file mutation attempted without a distributed fencing token');
        const valid = await this.redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] and tonumber(redis.call('get', KEYS[2])) == tonumber(ARGV[2]) then return 1 else return 0 end",
            2, this.monitoringLockKey, this.monitoringFenceKey, token, String(fencingToken),
        );
        if (Number(valid) !== 1) throw new Error('Stale monitoring fencing token; refusing file mutation');
    }

    private async initialize(): Promise<void> {
        if (this.initialized) return;
        if (!this.initialization) {
            this.initialization = (async () => {
                await mkdir(this.directory, { recursive: true });
                await mkdir(this.monitoringIndexDirectory, { recursive: true });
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
        // Normalize key spelling before matching so camelCase, snake_case,
        // kebab-case and case variants receive the same protection.
        const normalizedKey = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const sensitiveKeys = new Set([
            'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'password', 'currentpassword',
            'newpassword', 'passwordconfirmation', 'token', 'accesstoken', 'awsaccesskeyid', 'accesskeyid',
            'refreshtoken', 'idtoken', 'sessiontoken', 'securitytoken', 'bearertoken', 'secret',
            'secretaccesskey', 'awssecretaccesskey', 'clientsecret', 'signingsecret',
            'clienttoken', 'apikey', 'privatekey', 'signingkey', 'encryptionkey', 'keymaterial',
            'credential', 'credentials', 'otp', 'code', 'email', 'phone',
            'userid', 'actorid', 'targetuserid', 'sub', 'jti', 'body', 'query',
            'filter', 'payload', 'nationalid', 'taxid', 'storagekey',
            // Address/User profile data is personal data even when the key is not a credential.
            'name', 'fullname', 'firstname', 'lastname', 'senderfullname', 'recipientfullname',
            'buyer', 'recipient', 'address', 'addressline', 'street', 'alley', 'plaque', 'unit',
            'buildingname', 'deliveryinstructions', 'postalcode', 'postcode', 'zipcode',
            'city', 'province', 'district', 'region', 'location', 'phonenumber', 'emailaddress',
            'requestbody', 'responsebody',
        ]);
        if (sensitiveKeys.has(normalizedKey)) return '[REDACTED]';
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
        // A 429 is attacker-triggerable: aggregate it in bounded memory rather than
        // producing one console and disk write per rejected request.
        if (category === 'throttle') {
            this.aggregateThrottleEvent();
            return;
        }

        // Caller-provided data must never override canonical audit metadata.
        const record = this.sanitize({
            ...data,
            ...this.requestContext.get(),
            time: new Date().toISOString(),
            category: category.toUpperCase(),
            event,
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
                persistenceError: error instanceof Error ? error.name : 'unknown',
            }, 'Failed to persist categorized log');
        }
    }

    private aggregateThrottleEvent(): void {
        if (this.throttleShutdown) return;
        const now = new Date().toISOString();
        if (!this.throttleAggregate) this.throttleAggregate = { count: 0, firstAt: now, lastAt: now };
        this.throttleAggregate.count = Math.min(Number.MAX_SAFE_INTEGER, this.throttleAggregate.count + 1);
        this.throttleAggregate.lastAt = now;
        this.scheduleThrottleFlush();
    }

    private scheduleThrottleFlush(): void {
        if (this.throttleFlushTimer || this.throttleShutdown) return;
        this.throttleFlushTimer = setTimeout(() => {
            this.throttleFlushTimer = undefined;
            void this.flushThrottleAggregate();
        }, this.throttleFlushIntervalMs);
        this.throttleFlushTimer.unref?.();
    }

    private mergeThrottleAggregate(aggregate: { count: number; firstAt: string; lastAt: string }): void {
        if (!this.throttleAggregate) {
            this.throttleAggregate = { ...aggregate };
            return;
        }
        this.throttleAggregate.count = Math.min(Number.MAX_SAFE_INTEGER, this.throttleAggregate.count + aggregate.count);
        if (aggregate.firstAt < this.throttleAggregate.firstAt) this.throttleAggregate.firstAt = aggregate.firstAt;
        if (aggregate.lastAt > this.throttleAggregate.lastAt) this.throttleAggregate.lastAt = aggregate.lastAt;
    }

    private async flushThrottleAggregate(): Promise<void> {
        if (this.throttleFlushInFlight) {
            await this.throttleFlushInFlight;
            if (this.throttleAggregate && this.throttleShutdown) await this.flushThrottleAggregate();
            return;
        }
        const aggregate = this.throttleAggregate;
        if (!aggregate) return;
        this.throttleAggregate = undefined;
        this.throttleFlushInFlight = (async () => {
            const record = {
                time: new Date().toISOString(),
                category: 'THROTTLE',
                event: 'http.throttle_aggregate',
                count: aggregate.count,
                firstAt: aggregate.firstAt,
                lastAt: aggregate.lastAt,
                windowMs: this.throttleFlushIntervalMs,
            };
            try {
                await this.initialize();
                this.logger.warn(record, 'Aggregated HTTP rate-limit events');
                await this.appendRotating(FILES.throttle, JSON.stringify(record) + '\n');
            } catch (error) {
                this.logger.error({
                    category: 'THROTTLE',
                    event: 'http.throttle_aggregate_persistence_failed',
                    persistenceError: error instanceof Error ? error.name : 'unknown',
                }, 'Failed to persist aggregated rate-limit events');
                this.mergeThrottleAggregate(aggregate);
            } finally {
                this.throttleFlushInFlight = undefined;
                if (this.throttleAggregate && !this.throttleShutdown) this.scheduleThrottleFlush();
            }
        })();
        await this.throttleFlushInFlight;
    }

    async onModuleDestroy(): Promise<void> {
        this.throttleShutdown = true;
        if (this.throttleFlushTimer) clearTimeout(this.throttleFlushTimer);
        this.throttleFlushTimer = undefined;
        await this.flushThrottleAggregate();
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
                persistenceError: error instanceof Error ? error.name : 'unknown',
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
    /**
     * Initialize stream metadata once from the verified legacy JSONL checkpoint.
     * If stream data exists without its metadata, fail closed instead of guessing
     * whether Redis lost committed state.
     */
    private async ensureMonitoringStreamState(): Promise<void> {
        await this.ensureMonitoringIndex();
        const checkpointPath = path.join(this.monitoringIndexDirectory, 'checkpoint.json');
        const checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8')) as {
            sequence: number; hash: string;
        };
        const initializeScript = [
            "local seqExists = redis.call('exists', KEYS[1])",
            "local hashExists = redis.call('exists', KEYS[2])",
            "local baseExists = redis.call('exists', KEYS[3])",
            "if seqExists == 1 and hashExists == 1 and baseExists == 1 then",
            "  local seq = tonumber(redis.call('get', KEYS[1]))",
            "  local base = tonumber(redis.call('get', KEYS[3]))",
            "  local length = redis.call('xlen', KEYS[4])",
            "  if not seq or not base or seq < base or seq - base ~= length then return redis.error_reply('MONITORING_STREAM_STATE_MISMATCH') end",
            "  return 0",
            "end",
            "if seqExists ~= 0 or hashExists ~= 0 or baseExists ~= 0 then return redis.error_reply('MONITORING_STREAM_STATE_INCOMPLETE') end",
            "if redis.call('xlen', KEYS[4]) ~= 0 then return redis.error_reply('MONITORING_STREAM_STATE_MISSING') end",
            "redis.call('set', KEYS[1], ARGV[1])",
            "redis.call('set', KEYS[2], ARGV[2])",
            "redis.call('set', KEYS[3], ARGV[1])",
            "return 1",
        ].join('\n');
        await this.redis.eval(
            initializeScript,
            4,
            this.monitoringSequenceKey,
            this.monitoringHashKey,
            this.monitoringStreamBaseSequenceKey,
            this.monitoringStreamKey,
            String(checkpoint.sequence),
            checkpoint.hash,
        );
    }

    /**
     * Import complete records written by a pre-stream replica while holding the
     * shared legacy lock. A partial trailing line is discarded; complete valid
     * legacy records are committed to Redis before the projection tail is reset.
     */
    private async importLegacyProjectionTail(checkpoint: { evidenceSize: number; sequence: number; hash: string }): Promise<void> {
        const evidenceInfo = await stat(this.monitoringEvidencePath);
        const handle = await open(this.monitoringEvidencePath, 'r');
        let hasTrailingNewline = false;
        try {
            if (evidenceInfo.size > 0) {
                const lastByte = Buffer.alloc(1);
                await handle.read(lastByte, 0, 1, evidenceInfo.size - 1);
                hasTrailingNewline = lastByte[0] === 0x0a;
            }
        } finally {
            await handle.close();
        }

        const evidenceStream = createReadStream(this.monitoringEvidencePath, { encoding: 'utf8', start: checkpoint.evidenceSize });
        const lines = createInterface({ input: evidenceStream, crlfDelay: Infinity });
        const importLine = async (line: string): Promise<void> => {
            if (!line.trim()) return;
            const entry = JSON.parse(line) as {
                schemaVersion: number; sequence: number; previousHash: string;
                recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string;
            };
            const { hash, signature, ...unsigned } = entry;
            const calculatedHash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
            if (entry.schemaVersion !== 1 || !Number.isSafeInteger(entry.sequence)
                || !/^[a-f0-9]{64}$/.test(entry.hash) || hash !== calculatedHash) {
                throw new Error('Legacy monitoring tail failed evidence hash verification');
            }
            if (signature) {
                const secret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                if (!secret) throw new Error('Evidence HMAC secret is required to import signed legacy records');
                const expectedSignature = createHmac('sha256', secret).update(hash).digest('hex');
                const actual = Buffer.from(signature, 'hex');
                const expected = Buffer.from(expectedSignature, 'hex');
                if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                    throw new Error('Legacy monitoring tail failed HMAC verification');
                }
            }

            const currentSequence = Number(await this.redis.get(this.monitoringSequenceKey));
            const currentHash = await this.redis.get(this.monitoringHashKey);
            if (!Number.isSafeInteger(currentSequence) || !currentHash) {
                throw new Error('Monitoring Redis stream state is invalid while importing legacy records');
            }
            if (entry.sequence > currentSequence) {
                if (entry.sequence !== currentSequence + 1 || entry.previousHash !== currentHash) {
                    throw new Error('Legacy monitoring tail cannot be safely imported due to a sequence/hash gap');
                }
                const lockToken = this.monitoringLockContext.getStore()?.token ?? '';
                const fencingToken = this.monitoringLockContext.getStore()?.fencingToken ?? 0;
                const importScript = [
                    "if redis.call('get', KEYS[1]) ~= ARGV[1] then return redis.error_reply('STALE_MONITORING_LOCK') end",
                    "if redis.call('get', KEYS[2]) ~= ARGV[2] then return redis.error_reply('STALE_FENCING_TOKEN') end",
                    "if redis.call('get', KEYS[3]) ~= ARGV[3] then return redis.error_reply('MONITORING_SEQUENCE_CONFLICT') end",
                    "if redis.call('get', KEYS[4]) ~= ARGV[4] then return redis.error_reply('MONITORING_HASH_CONFLICT') end",
                    "local id = redis.call('xadd', KEYS[5], '*', 'sequence', ARGV[5], 'hash', ARGV[6], 'record', ARGV[7])",
                    "redis.call('set', KEYS[3], ARGV[5])",
                    "redis.call('set', KEYS[4], ARGV[6])",
                    "return id",
                ].join('\n');
                await this.redis.eval(
                    importScript, 5,
                    this.monitoringLockKey, this.monitoringFenceKey,
                    this.monitoringSequenceKey, this.monitoringHashKey, this.monitoringStreamKey,
                    lockToken, String(fencingToken), String(currentSequence), currentHash,
                    String(entry.sequence), entry.hash, line,
                );
            } else if (entry.sequence === currentSequence && entry.hash !== currentHash) {
                throw new Error('Legacy monitoring tail conflicts with the latest Redis stream record');
            }
        };

        // Keep one line of look-ahead so an unterminated final fragment can be
        // discarded without opening and scanning the tail a second time.
        let pendingLine: string | undefined;
        try {
            for await (const line of lines) {
                if (pendingLine !== undefined) await importLine(pendingLine);
                pendingLine = line;
            }
            if (hasTrailingNewline && pendingLine !== undefined) await importLine(pendingLine);
        } finally {
            evidenceStream.destroy();
        }
    }

    /**
     * Project committed stream entries to the legacy JSONL and hourly index.
     * The stream is authoritative; projection is idempotent by sequence/hash.
     * Cursor advancement happens only after the evidence and index checkpoints.
     */
    private async projectMonitoringStream(): Promise<void> {
        // Recover a crash during a JSONL append before rebuilding the index.
        // Redis Stream is authoritative, so bytes beyond the last durable
        // checkpoint are discarded and replayed from the stream.
        const checkpointPath = path.join(this.monitoringIndexDirectory, 'checkpoint.json');
        const savedCheckpoint = JSON.parse(await readFile(checkpointPath, 'utf8')) as {
            evidenceSize: number; sequence: number; hash: string; streamId?: string;
        };
        const evidenceSize = await stat(this.monitoringEvidencePath).then((info) => info.size).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return 0;
            throw error;
        });
        if (evidenceSize < savedCheckpoint.evidenceSize) {
            throw new Error('Monitoring JSONL projection is shorter than its durable checkpoint');
        }
        if (evidenceSize > savedCheckpoint.evidenceSize) {
            // Complete records may have been written by an older replica that
            // still shares the legacy lock. Import them before rebuilding from
            // the stream; a partial final line is safely discarded.
            await this.importLegacyProjectionTail(savedCheckpoint);
            const evidenceFile = await open(this.monitoringEvidencePath, 'r+');
            try {
                await evidenceFile.truncate(savedCheckpoint.evidenceSize);
                await evidenceFile.sync();
            } finally {
                await evidenceFile.close();
            }
            // The durable checkpoint and hourly index describe exactly the
            // prefix we just retained. Keep them intact: the Redis Stream is
            // authoritative for everything after this cursor, including complete
            // legacy records imported above. Rebuilding the whole index here is
            // both unnecessary and can turn a torn-tail repair into an O(history)
            // operation.
        }

        let cursor = savedCheckpoint.streamId ?? '0-0';
        let projectionCheckpoint = savedCheckpoint;
        for (;;) {
            const response = await this.redis.xread('COUNT', 100, 'STREAMS', this.monitoringStreamKey, cursor) as
                Array<[string, Array<[string, string[]]>]> | null;
            const entries = response?.[0]?.[1] ?? [];
            if (entries.length === 0) return;

            for (const [streamId, fields] of entries) {
                const values = new Map<string, string>();
                for (let index = 0; index < fields.length; index += 2) {
                    const fieldName = fields[index];
                    const fieldValue = fields[index + 1];
                    if (fieldName !== undefined && fieldValue !== undefined) values.set(fieldName, fieldValue);
                }
                const line = values.get('record');
                if (!line) throw new Error('Monitoring stream entry is missing its record payload');
                const entry = JSON.parse(line) as {
                    schemaVersion: number; sequence: number; previousHash: string;
                    recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string;
                };
                const { hash, signature, ...unsigned } = entry;
                const calculatedHash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                if (entry.schemaVersion !== 1 || !Number.isSafeInteger(entry.sequence)
                    || !/^[a-f0-9]{64}$/.test(entry.hash) || hash !== calculatedHash) {
                    throw new Error('Monitoring stream entry failed evidence hash verification');
                }
                if (signature) {
                    const secret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                    if (!secret) throw new Error('Evidence HMAC secret is required to verify stream signatures');
                    const expectedSignature = createHmac('sha256', secret).update(hash).digest('hex');
                    const actual = Buffer.from(signature, 'hex');
                    const expected = Buffer.from(expectedSignature, 'hex');
                    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                        throw new Error('Monitoring stream entry failed HMAC verification');
                    }
                }

                await this.ensureMonitoringIndex();
                const checkpointPath = path.join(this.monitoringIndexDirectory, 'checkpoint.json');
                const checkpoint = JSON.parse(await readFile(checkpointPath, 'utf8')) as {
                    evidenceSize: number; sequence: number; hash: string; streamId?: string;
                };
                projectionCheckpoint = checkpoint;
                if (checkpoint.sequence < entry.sequence) {
                    if (entry.sequence !== checkpoint.sequence + 1 || entry.previousHash !== checkpoint.hash) {
                        throw new Error('Monitoring stream projection detected a sequence gap or hash-chain mismatch');
                    }
                    const projectedLine = line + '\n';
                    await this.assertMonitoringLockOwnership();
                    const evidenceFile = await open(this.monitoringEvidencePath, 'a');
                    try {
                        await evidenceFile.writeFile(projectedLine, 'utf8');
                        await evidenceFile.sync();
                    } finally {
                        await evidenceFile.close();
                    }
                    const hourKey = entry.recordedAt.slice(0, 13).replace(/[-T]/g, '');
                    await this.appendMonitoringIndexRecord(
                        path.join(this.monitoringIndexDirectory, `${hourKey}.jsonl`),
                        projectedLine,
                        entry.sequence,
                        entry.hash,
                    );
                    projectionCheckpoint = {
                        evidenceSize: (await stat(this.monitoringEvidencePath)).size,
                        sequence: entry.sequence,
                        hash: entry.hash,
                    };
                } else if (checkpoint.sequence === entry.sequence && checkpoint.hash !== entry.hash) {
                    throw new Error('Monitoring stream and JSONL projection disagree at the same sequence');
                }
                // Cursor and projection checkpoint are persisted together locally.
                // A restart replays from 0-0 if needed; sequence/hash make replay idempotent.
                await this.saveMonitoringCheckpoint({ ...projectionCheckpoint, streamId });
                projectionCheckpoint = { ...projectionCheckpoint, streamId };
                cursor = streamId;
            }
        }
    }

    /**
     * Commit monitoring evidence atomically to Redis Stream. JSONL and indexes are
     * rebuildable projections and never decide whether a sample was committed.
     */
    async recordMonitoringSample(sample: Record<string, unknown>): Promise<void> {
        if (this.monitoringQueueDepth >= this.monitoringQueueCapacity) {
            this.monitoringDroppedSamples += 1;
            this.logger.warn({
                event: 'monitoring_sample_dropped',
                queueDepth: this.monitoringQueueDepth,
                queueCapacity: this.monitoringQueueCapacity,
                droppedSamples: this.monitoringDroppedSamples,
            }, 'Monitoring persistence queue is full; dropping newest sample');
            return;
        }
        this.monitoringQueueDepth += 1;
        this.monitoringWriteQueue = this.monitoringWriteQueue.catch(() => undefined).then(() =>
            this.withMonitoringFileLock(async (fencingToken) => {
                await this.initialize();
                await this.ensureMonitoringStreamState();
                await this.projectMonitoringStream();

                const currentSequence = Number(await this.redis.get(this.monitoringSequenceKey));
                const previousHash = await this.redis.get(this.monitoringHashKey);
                if (!Number.isSafeInteger(currentSequence) || currentSequence < 0 || !previousHash) {
                    throw new Error('Monitoring Redis stream state is invalid');
                }

                const unsigned = {
                    schemaVersion: 1,
                    sequence: currentSequence + 1,
                    previousHash,
                    recordedAt: new Date().toISOString(),
                    sample: this.sanitize(sample) as Record<string, unknown>,
                };
                const hash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                const hmacSecret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                const signature = hmacSecret
                    ? createHmac('sha256', hmacSecret).update(hash).digest('hex')
                    : undefined;
                const line = JSON.stringify({ ...unsigned, hash, ...(signature ? { signature } : {}) });

                const commitScript = [
                    "if redis.call('get', KEYS[1]) ~= ARGV[1] then return redis.error_reply('STALE_MONITORING_LOCK') end",
                    "if redis.call('get', KEYS[2]) ~= ARGV[2] then return redis.error_reply('STALE_FENCING_TOKEN') end",
                    "if redis.call('get', KEYS[3]) ~= ARGV[3] then return redis.error_reply('MONITORING_SEQUENCE_CONFLICT') end",
                    "if redis.call('get', KEYS[4]) ~= ARGV[4] then return redis.error_reply('MONITORING_HASH_CONFLICT') end",
                    "local id = redis.call('xadd', KEYS[5], '*', 'sequence', ARGV[5], 'hash', ARGV[6], 'record', ARGV[7])",
                    "redis.call('set', KEYS[3], ARGV[5])",
                    "redis.call('set', KEYS[4], ARGV[6])",
                    "return id",
                ].join('\n');
                await this.redis.eval(
                    commitScript,
                    5,
                    this.monitoringLockKey,
                    this.monitoringFenceKey,
                    this.monitoringSequenceKey,
                    this.monitoringHashKey,
                    this.monitoringStreamKey,
                    this.monitoringLockContext.getStore()?.token ?? '',
                    String(fencingToken),
                    String(currentSequence),
                    previousHash,
                    String(unsigned.sequence),
                    hash,
                    line,
                );
                // A successful XADD is the commit point. Projection failure is
                // recoverable and must not roll back or hide the committed event.
                this.monitoringHistoryCache.clear();
                try {
                    await this.projectMonitoringStream();
                } catch (projectionError) {
                    this.logger.error({
                        event: 'monitoring_projection_degraded',
                        committedSequence: unsigned.sequence,
                        error: projectionError instanceof Error ? projectionError.message : 'unknown',
                    }, 'Monitoring sample is committed to Redis Stream; JSONL projection will be retried');
                }
            }),
        ).catch((error) => {
            this.logger.error({
                event: 'monitoring_evidence_write_failed',
                persistenceError: error instanceof Error ? error.message : 'unknown',
            }, 'Failed to commit monitoring evidence to Redis Stream');
        }).finally(() => {
            this.monitoringQueueDepth = Math.max(0, this.monitoringQueueDepth - 1);
        });
    }
    /**
     * Build the hourly lookup index from the authoritative evidence file.
     * The full chain is verified once during index construction; history reads
     * then verify each selected record hash without rescanning older partitions.
     */
    private async saveMonitoringCheckpoint(checkpoint: { evidenceSize: number; sequence: number; hash: string; streamId?: string }): Promise<void> {
        const checkpointPath = path.join(this.monitoringIndexDirectory, 'checkpoint.json');
        const tempPath = `${checkpointPath}.${process.pid}.tmp`;
        const payload = {
            ...checkpoint,
            updatedAt: new Date().toISOString(),
            checksum: createHash('sha256').update(JSON.stringify(checkpoint)).digest('hex'),
            ...(this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET')
                ? { signature: createHmac('sha256', this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET')!).update(JSON.stringify(checkpoint)).digest('hex') }
                : {}),
        };
        await this.assertMonitoringLockOwnership();
        await writeFile(tempPath, JSON.stringify(payload), 'utf8');
        await this.assertMonitoringLockOwnership();
        await rename(tempPath, checkpointPath);
    }

    private async appendMonitoringIndexRecord(indexPath: string, line: string, sequence: number, hash: string): Promise<void> {
        try {
            const info = await stat(indexPath);
            if (info.size > 0) {
                const handle = await open(indexPath, 'r');
                try {
                    const tailLength = Math.min(info.size, 1024 * 1024);
                    const tail = Buffer.alloc(tailLength);
                    await handle.read(tail, 0, tailLength, info.size - tailLength);
                    const lastLine = tail.toString('utf8').trimEnd().split(/\r?\n/).pop();
                    if (lastLine) {
                        const last = JSON.parse(lastLine) as { sequence: number; hash: string };
                        if (last.sequence === sequence) {
                            if (last.hash !== hash) throw new Error('Monitoring index sequence collision detected');
                            return;
                        }
                        if (last.sequence > sequence) {
                            throw new Error('Monitoring index sequence is ahead of the evidence checkpoint');
                        }
                    }
                } finally {
                    await handle.close();
                }
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        await this.assertMonitoringLockOwnership();
        await appendFile(indexPath, line, 'utf8');
    }

    private async ensureMonitoringIndex(): Promise<void> {
        if (this.monitoringIndexReady) {
            const [evidenceInfo, savedCheckpoint] = await Promise.all([
                stat(this.monitoringEvidencePath).catch((error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return undefined;
                    throw error;
                }),
                readFile(path.join(this.monitoringIndexDirectory, 'checkpoint.json'), 'utf8')
                    .then((content) => JSON.parse(content) as { evidenceSize?: number })
                    .catch(() => undefined),
            ]);
            if ((evidenceInfo?.size ?? 0) === (savedCheckpoint?.evidenceSize ?? -1)) return;
            this.monitoringIndexReady = false;
            delete this.monitoringIndexBuild;
        }
        if (!this.monitoringIndexBuild) {
            this.monitoringIndexBuild = (async () => {
                await mkdir(this.monitoringIndexDirectory, { recursive: true });
                const checkpointPath = path.join(this.monitoringIndexDirectory, 'checkpoint.json');
                let checkpoint: { evidenceSize: number; sequence: number; hash: string } | undefined;
                try {
                    const saved = JSON.parse(await readFile(checkpointPath, 'utf8')) as {
                        evidenceSize: number; sequence: number; hash: string; streamId?: string; checksum: string; signature?: string;
                    };
                    const unsigned = {
                        evidenceSize: saved.evidenceSize,
                        sequence: saved.sequence,
                        hash: saved.hash,
                        ...(typeof saved.streamId === 'string' ? { streamId: saved.streamId } : {}),
                    };
                    const serialized = JSON.stringify(unsigned);
                    const checksum = createHash('sha256').update(serialized).digest('hex');
                    const secret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                    const expectedCheckpointSignature = secret ? createHmac('sha256', secret).update(serialized).digest('hex') : undefined;
                    const actualCheckpointSignature = saved.signature ? Buffer.from(saved.signature, 'hex') : Buffer.alloc(0);
                    const expectedCheckpointBuffer = expectedCheckpointSignature ? Buffer.from(expectedCheckpointSignature, 'hex') : Buffer.alloc(0);
                    const signatureValid = secret
                        ? actualCheckpointSignature.length === expectedCheckpointBuffer.length
                        && timingSafeEqual(actualCheckpointSignature, expectedCheckpointBuffer)
                        : saved.signature === undefined;
                    if (saved.checksum === checksum && signatureValid && Number.isSafeInteger(saved.evidenceSize)
                        && saved.evidenceSize >= 0 && Number.isSafeInteger(saved.sequence) && saved.sequence >= 0
                        && /^[a-f0-9]{64}$/.test(saved.hash)) {
                        checkpoint = unsigned;
                    }
                } catch {
                    // No valid checkpoint: perform a full verified index rebuild.
                }

                const evidenceInfo = await stat(this.monitoringEvidencePath).catch((error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return undefined;
                    throw error;
                });
                if (!evidenceInfo) {
                    await rm(this.monitoringIndexDirectory, { recursive: true, force: true });
                    await mkdir(this.monitoringIndexDirectory, { recursive: true });
                    await this.saveMonitoringCheckpoint({ evidenceSize: 0, sequence: 0, hash: '0'.repeat(64) });
                    this.monitoringIndexReady = true;
                    return;
                }

                const canResume = checkpoint !== undefined && evidenceInfo.size >= checkpoint.evidenceSize;
                if (!canResume) {
                    await rm(this.monitoringIndexDirectory, { recursive: true, force: true });
                    await mkdir(this.monitoringIndexDirectory, { recursive: true });
                    checkpoint = { evidenceSize: 0, sequence: 0, hash: '0'.repeat(64) };
                }

                let previousHash = checkpoint!.hash;
                let expectedSequence = checkpoint!.sequence;
                let lastGoodSize = checkpoint!.evidenceSize;
                let evidenceStream;
                try {
                    evidenceStream = createReadStream(this.monitoringEvidencePath, {
                        encoding: 'utf8',
                        ...(canResume && checkpoint!.evidenceSize > 0 ? { start: checkpoint!.evidenceSize } : {}),
                    });
                    const lines = createInterface({ input: evidenceStream, crlfDelay: Infinity });
                    for await (const line of lines) {
                        if (!line.trim()) continue;
                        const entry = JSON.parse(line) as {
                            schemaVersion: number; sequence: number; previousHash: string;
                            recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string;
                        };
                        const { hash, signature, ...unsigned } = entry;
                        const calculated = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                        if (entry.schemaVersion !== 1 || entry.sequence !== expectedSequence + 1
                            || entry.previousHash !== previousHash || hash !== calculated) {
                            throw new Error('Monitoring evidence hash-chain verification failed while updating time index');
                        }
                        if (signature) {
                            const secret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
                            if (!secret) throw new Error('Evidence HMAC secret is required to verify existing signatures');
                            const expectedSignature = createHmac('sha256', secret).update(hash).digest('hex');
                            const actual = Buffer.from(signature, 'hex');
                            const expected = Buffer.from(expectedSignature, 'hex');
                            if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
                                throw new Error('Monitoring evidence signature verification failed');
                            }
                        }
                        const hourKey = entry.recordedAt.slice(0, 13).replace(/[-T]/g, '');
                        await this.appendMonitoringIndexRecord(path.join(this.monitoringIndexDirectory, `${hourKey}.jsonl`), line + '\n', entry.sequence, hash);
                        expectedSequence = entry.sequence;
                        previousHash = hash;
                        lastGoodSize += Buffer.byteLength(line, 'utf8') + 1;
                    }
                } finally {
                    evidenceStream?.destroy();
                }
                const finalSize = (await stat(this.monitoringEvidencePath)).size;
                if (lastGoodSize !== finalSize) {
                    throw new Error('Monitoring evidence ends with an incomplete record; index checkpoint was not advanced');
                }
                await this.saveMonitoringCheckpoint({ evidenceSize: finalSize, sequence: expectedSequence, hash: previousHash });
                this.monitoringIndexReady = true;
            })().catch((error) => {
                delete this.monitoringIndexBuild;
                throw error;
            });
        }
        await this.monitoringIndexBuild;
    }

    /**
     * Read and verify the append-only monitoring evidence on demand.
     * Aggregates only operational numeric measurements; identifiers and chain
     * metadata are never included in the numeric summaries.
     */
    async getMonitoringEvidence(requestedLimit = 100, requestedRange = '24h', requestedBucket = '2h', includeSamples = false): Promise<Record<string, unknown>> {
        const cacheKey = `${requestedRange}:${requestedBucket}`;
        if (!includeSamples) {
            const cached = this.monitoringHistoryCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) return cached.value;
            const inFlight = this.monitoringHistoryInFlight.get(cacheKey);
            if (inFlight) return inFlight;
            const pending = this.buildMonitoringEvidence(requestedLimit, requestedRange, requestedBucket, false)
                .then((value) => {
                    this.monitoringHistoryCache.set(cacheKey, { expiresAt: Date.now() + this.monitoringHistoryCacheTtlMs, value });
                    while (this.monitoringHistoryCache.size > 8) {
                        const oldestKey = this.monitoringHistoryCache.keys().next().value;
                        if (oldestKey === undefined) break;
                        this.monitoringHistoryCache.delete(oldestKey);
                    }
                    return value;
                })
                .finally(() => this.monitoringHistoryInFlight.delete(cacheKey));
            this.monitoringHistoryInFlight.set(cacheKey, pending);
            return pending;
        }
        return this.buildMonitoringEvidence(requestedLimit, requestedRange, requestedBucket, true);
    }

    private async buildMonitoringEvidence(requestedLimit = 100, requestedRange = '24h', requestedBucket = '2h', includeSamples = false): Promise<Record<string, unknown>> {
        return this.withMonitoringFileLock(() =>
            this.buildMonitoringEvidenceLocked(requestedLimit, requestedRange, requestedBucket, includeSamples),
        );
    }

    private async buildMonitoringEvidenceLocked(requestedLimit = 100, requestedRange = '24h', requestedBucket = '2h', includeSamples = false): Promise<Record<string, unknown>> {
        await this.initialize();
        await this.ensureMonitoringStreamState();
        await this.projectMonitoringStream();
        await this.ensureMonitoringIndex();
        const limit = Math.max(1, Math.min(20, Math.floor(requestedLimit) || 20));
        const rangeDurations: Record<string, number> = {
            '1h': 60 * 60 * 1000, '6h': 6 * 60 * 60 * 1000, '12h': 12 * 60 * 60 * 1000,
            '24h': 24 * 60 * 60 * 1000, '3d': 3 * 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000,
            '30d': 30 * 24 * 60 * 60 * 1000,
        };
        const bucketDurations: Record<string, number> = {
            '15m': 15 * 60 * 1000, '30m': 30 * 60 * 1000,
            '1h': 60 * 60 * 1000, '2h': 2 * 60 * 60 * 1000,
            '6h': 6 * 60 * 60 * 1000, '12h': 12 * 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000,
        };
        if (rangeDurations[requestedRange] === undefined) throw new Error('Unsupported monitoring range');
        if (bucketDurations[requestedBucket] === undefined) throw new Error('Unsupported monitoring bucket');
        const bucketMs = bucketDurations[requestedBucket];
        const rangeStart = Date.now() - rangeDurations[requestedRange];
        if (rangeDurations[requestedRange] / bucketDurations[requestedBucket] > this.monitoringHistoryMaxBuckets) throw new Error(`Selected bucket creates more than ${this.monitoringHistoryMaxBuckets} time buckets for this range`);
        const aggregates = new Map<string, { count: number; total: number; min: number; max: number; latest: number }>();
        const bucketMap = new Map<number, {
            start: string; end: string; sampleCount: number; firstRecordedAt: string; lastRecordedAt: string;
            metrics: Map<string, { count: number; total: number; min: number; max: number; first: number; last: number }>;
        }>();
        const samples: Array<Record<string, unknown>> = [];
        let totalSamples = 0, rangeSamples = 0, signedSamples = 0;
        let firstRecordedAt: string | null = null, lastRecordedAt: string | null = null;
        let firstInRange: string | null = null, lastInRange: string | null = null;
        let verifiedIndexedRecords = 0;
        const hmacSecret = this.config.get<string>('INFRA_EVIDENCE_HMAC_SECRET');
        const addNumbers = (value: unknown, prefix: string, target: Map<string, { count: number; total: number; min: number; max: number; latest: number }>): void => {
            if (Array.isArray(value)) { value.forEach((item, index) => addNumbers(item, `${prefix}[${index}]`, target)); return; }
            if (!value || typeof value !== 'object') {
                if (typeof value !== 'number' || !Number.isFinite(value)) return;
                const metric = prefix.split('.').pop() ?? '';
                if (!/(Percent|Ms|Bytes)$/i.test(metric) && !prefix.includes('loadAverage[')) return;
                const current = target.get(prefix) ?? { count: 0, total: 0, min: value, max: value, latest: value };
                current.count++; current.total += value; current.min = Math.min(current.min, value);
                current.max = Math.max(current.max, value); current.latest = value; target.set(prefix, current); return;
            }
            for (const [key, child] of Object.entries(value as Record<string, unknown>)) addNumbers(child, prefix ? `${prefix}.${key}` : key, target);
        };
        try {
            const startHour = new Date(rangeStart);
            startHour.setUTCMinutes(0, 0, 0);
            const endHour = new Date();
            endHour.setUTCMinutes(0, 0, 0);
            for (let hour = startHour.getTime(); hour <= endHour.getTime(); hour += 60 * 60 * 1000) {
                const hourKey = new Date(hour).toISOString().slice(0, 13).replace(/[-T]/g, '');
                const indexPath = path.join(this.monitoringIndexDirectory, `${hourKey}.jsonl`);
                let indexStream;
                try {
                    await stat(indexPath);
                    indexStream = createReadStream(indexPath, { encoding: 'utf8' });
                } catch {
                    continue;
                }
                const lines = createInterface({ input: indexStream, crlfDelay: Infinity });
                for await (const line of lines) {
                    if (!line.trim()) continue;
                    let entry: { schemaVersion: number; sequence: number; previousHash: string; recordedAt: string; sample: Record<string, unknown>; hash: string; signature?: string };
                    try { entry = JSON.parse(line); } catch { throw new Error('Monitoring evidence contains an invalid JSON record'); }
                    const { hash, signature, ...unsigned } = entry;
                    const calculated = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
                    if (entry.schemaVersion !== 1 || hash !== calculated)
                        throw new Error('Monitoring evidence indexed record hash verification failed');
                    verifiedIndexedRecords++;
                    if (signature) {
                        if (!hmacSecret) throw new Error('Evidence HMAC secret is required to verify signed records');
                        const expectedSignature = createHmac('sha256', hmacSecret).update(hash).digest('hex');
                        const actual = Buffer.from(signature, 'hex'), expected = Buffer.from(expectedSignature, 'hex');
                        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('Monitoring evidence signature verification failed');
                        signedSamples++;
                    }
                    totalSamples++;
                    firstRecordedAt ??= entry.recordedAt; lastRecordedAt = entry.recordedAt;
                    const timestamp = Date.parse(entry.recordedAt);
                    if (!Number.isFinite(timestamp) || timestamp < rangeStart) continue;
                    rangeSamples++; firstInRange ??= entry.recordedAt; lastInRange = entry.recordedAt;
                    const sampleMetrics = new Map<string, { count: number; total: number; min: number; max: number; latest: number }>();
                    addNumbers(entry.sample?.resources, 'resources', sampleMetrics);
                    if (Array.isArray(entry.sample?.services)) {
                        for (const service of entry.sample.services as Array<Record<string, unknown>>) {
                            const serviceName = typeof service.name === 'string' ? service.name : 'unknown';
                            addNumbers(service, `services.${serviceName}`, sampleMetrics);
                        }
                    }
                    for (const [key, value] of sampleMetrics) {
                        const aggregate = aggregates.get(key) ?? { ...value };
                        if (aggregates.has(key)) { aggregate.count += value.count; aggregate.total += value.total; aggregate.min = Math.min(aggregate.min, value.min); aggregate.max = Math.max(aggregate.max, value.max); aggregate.latest = value.latest; }
                        aggregates.set(key, aggregate);
                    }
                    const bucketStart = Math.floor(timestamp / bucketMs) * bucketMs;
                    let bucket = bucketMap.get(bucketStart);
                    if (!bucket) {
                        bucket = { start: new Date(bucketStart).toISOString(), end: new Date(bucketStart + bucketMs).toISOString(), sampleCount: 0, firstRecordedAt: entry.recordedAt, lastRecordedAt: entry.recordedAt, metrics: new Map() };
                        bucketMap.set(bucketStart, bucket);
                    }
                    bucket.sampleCount++; bucket.lastRecordedAt = entry.recordedAt;
                    for (const [key, value] of sampleMetrics) {
                        const metric = bucket.metrics.get(key) ?? { count: 0, total: 0, min: value.min, max: value.max, first: value.latest, last: value.latest };
                        metric.count += value.count; metric.total += value.total; metric.min = Math.min(metric.min, value.min); metric.max = Math.max(metric.max, value.max); metric.last = value.latest;
                        bucket.metrics.set(key, metric);
                    }
                    if (includeSamples) {
                        samples.push({ sequence: entry.sequence, recordedAt: entry.recordedAt, observedAt: entry.sample?.observedAt ?? null, overallStatus: entry.sample?.overallStatus ?? 'unknown', intervalMs: entry.sample?.intervalMs ?? null, services: entry.sample?.services ?? [], resources: entry.sample?.resources ?? null });
                        if (samples.length > limit) samples.shift();
                    }
                }
                indexStream?.destroy();
            }
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        const sortedBuckets = [...bucketMap.entries()].sort((a, b) => a[0] - b[0]);
        const allowedMetricKeys = new Set([
            'resources.host.cpuPercent',
            'resources.host.memoryUsagePercent',
            'resources.container.memoryUsagePercent',
            'resources.disk.usagePercent',
            'resources.process.eventLoopLagMs',
            'services.mongodb.latencyMs',
            'services.redis.latencyMs',
            'services.smtp.latencyMs',
        ]);
        const maxBuckets = this.monitoringHistoryMaxBuckets;
        const visibleBuckets = sortedBuckets.slice(-maxBuckets);
        const response: Record<string, unknown> = {
            integrity: { status: totalSamples > 0 ? 'verified' : 'empty', algorithm: 'SHA-256 hash chain', chain: 'fully_verified_during_index_build', indexedRecordsHashVerified: verifiedIndexedRecords, hmac: signedSamples > 0 ? 'record_signatures_verified' : 'not_configured_or_no_signed_records', signedSamples, rangeRecordsRead: totalSamples, firstRecordedAt, lastRecordedAt },
            range: { requested: requestedRange, from: new Date(rangeStart).toISOString(), to: new Date().toISOString(), matchingSamples: rangeSamples, firstRecordedAt: firstInRange, lastRecordedAt: lastInRange },
            resolution: { bucket: requestedBucket, bucketMs, totalBuckets: sortedBuckets.length, returnedBuckets: visibleBuckets.length, maxBuckets, truncated: sortedBuckets.length > visibleBuckets.length },
            pagination: { samplesIncluded: includeSamples, returnedSamples: samples.length, matchingSamples: rangeSamples, limit: includeSamples ? limit : 0, maxLimit: 100, truncated: includeSamples && rangeSamples > samples.length },
            metricPriority: ['resources.host.cpuPercent', 'resources.host.memoryUsagePercent', 'resources.container.memoryUsagePercent', 'resources.disk.usagePercent', 'resources.process.eventLoopLagMs', 'services.mongodb.latencyMs', 'services.redis.latencyMs', 'services.smtp.latencyMs'],
            averages: Object.fromEntries([...aggregates.entries()].filter(([key]) => allowedMetricKeys.has(key)).map(([key, value]) => [key, { count: value.count, average: Number((value.total / value.count).toFixed(2)), min: value.min, max: value.max, latest: value.latest }])),
            buckets: visibleBuckets.map(([_timestamp, bucket]) => ({ start: bucket.start, end: bucket.end, sampleCount: bucket.sampleCount, firstRecordedAt: bucket.firstRecordedAt, lastRecordedAt: bucket.lastRecordedAt, metrics: Object.fromEntries([...bucket.metrics.entries()].filter(([key]) => allowedMetricKeys.has(key)).map(([key, value]) => [key, { count: value.count, average: Number((value.total / value.count).toFixed(2)), min: value.min, max: value.max, first: value.first, last: value.last }])) })),
            ...(includeSamples ? { samples } : {}),
        };
        const responseBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
        if (responseBytes > this.monitoringHistoryMaxResponseBytes) {
            throw new Error('Monitoring history response exceeds the 128 KiB response budget');
        }
        return response;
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
