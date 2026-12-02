import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const RELEASE_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const RENEW_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end";

export interface RedisCapacityLease {
  assertActive(): void;
  release(): Promise<void>;
}

/**
 * A fail-closed, cross-replica semaphore built from token-owned Redis leases.
 * It deliberately has no waiting queue: overload is rejected immediately so
 * requests cannot accumulate in process memory or in Redis.
 */
@Injectable()
export class RedisCapacityLimiter {
  constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

  async acquire(
    resource: string,
    capacity: number,
    leaseMs = 120_000,
    onLost?: () => void,
  ): Promise<RedisCapacityLease | null> {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 256) {
      throw new ServiceUnavailableException('Capacity limiter is misconfigured.');
    }
    const token = randomUUID();
    let key: string | undefined;
    try {
      for (let slot = 0; slot < capacity; slot += 1) {
        const candidate = `oapi:capacity:${resource}:${slot}`;
        const result = await this.redis.set(candidate, token, 'PX', leaseMs, 'NX');
        if (result === 'OK') {
          key = candidate;
          break;
        }
      }
    } catch {
      throw new ServiceUnavailableException('Capacity control is temporarily unavailable.');
    }
    if (!key) return null;

    let released = false;
    let lost = false;
    let renewing = false;
    const leaseKey = key;
    const heartbeat = setInterval(() => {
      if (released || lost || renewing) return;
      renewing = true;
      void this.redis.eval(RENEW_SCRIPT, 1, leaseKey, token, String(leaseMs))
        .then(result => {
          if (result !== 1 && !released && !lost) {
            lost = true;
            onLost?.();
          }
        })
        .catch(() => {
          if (!released && !lost) {
            lost = true;
            onLost?.();
          }
        })
        .finally(() => { renewing = false; });
    }, Math.max(1000, Math.floor(leaseMs / 3)));
    heartbeat.unref();

    return {
      assertActive: () => {
        if (released || lost) {
          throw new ServiceUnavailableException('Capacity lease was lost; the operation was stopped safely.');
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        try {
          await this.redis.eval(RELEASE_SCRIPT, 1, leaseKey, token);
        } catch {
          // The bounded TTL is the final recovery mechanism if Redis is down.
        }
      },
    };
  }

  async run<T>(
    resource: string,
    capacity: number,
    work: (lease: RedisCapacityLease) => Promise<T>,
    leaseMs = 120_000,
    onLost?: () => void,
  ): Promise<T> {
    const lease = await this.acquire(resource, capacity, leaseMs, onLost);
    if (!lease) {
      throw new ServiceUnavailableException('The service is at capacity. Retry shortly.');
    }
    try {
      lease.assertActive();
      const result = await work(lease);
      lease.assertActive();
      return result;
    } finally {
      await lease.release();
    }
  }
}
