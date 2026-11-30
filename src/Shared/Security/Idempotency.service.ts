import { ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Inject } from '@nestjs/common';

@Injectable()
export class IdempotencyService {
    constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

    async execute<T>(scope: string, key: string, fingerprint: unknown, operation: () => Promise<T>): Promise<T> {
        if (!key || key.length < 8 || key.length > 128) {
            throw new ConflictException('A valid Idempotency-Key header (8-128 characters) is required.');
        }

        const digest = createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');
        const cacheKey = `idempotency:result:${scope}:${key}`;
        const lockKey = `idempotency:lock:${scope}:${key}`;

        try {
            const cached = await this.redis.get(cacheKey);
            if (cached) {
                const entry = JSON.parse(cached) as { fingerprint: string; result: T };
                if (entry.fingerprint !== digest) {
                    throw new ConflictException('Idempotency-Key was already used with a different request.');
                }
                return entry.result;
            }

            const lockToken = randomUUID();
            const claimed = await this.redis.set(lockKey, lockToken, 'EX', 30, 'NX');
            if (claimed !== 'OK') {
                throw new ConflictException('An identical request is already being processed. Retry shortly with the same Idempotency-Key.');
            }

            try {
                const result = await operation();
                await this.redis.set(cacheKey, JSON.stringify({ fingerprint: digest, result }), 'EX', 86400);
                return result;
            } finally {
                await this.redis.eval(
                    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
                    1,
                    lockKey,
                    lockToken,
                );
            }
        } catch (error) {
            if (error instanceof ConflictException) throw error;
            throw new ServiceUnavailableException('Idempotency protection is temporarily unavailable.');
        }
    }
}
