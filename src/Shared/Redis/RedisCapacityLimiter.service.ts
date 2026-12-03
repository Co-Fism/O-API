import { Inject, Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const ACQUIRE_SCRIPT = [
  "for i = 1, #KEYS do",
  "  local result = redis.call('SET', KEYS[i], ARGV[1], 'PX', ARGV[2], 'NX')",
  "  if result == 'OK' then return i end",
  "  -- Make a retried acquisition idempotent if its first response was lost.",
  "  if redis.call('GET', KEYS[i]) == ARGV[1] then return i end",
  "end",
  "return 0",
].join('\n');
const RELEASE_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end";
const RENEW_SCRIPT = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end";

export interface RedisCapacityLease {
  assertActive(): void;
  release(): Promise<void>;
}

/**
 * A fail-closed, cross-replica semaphore built from token-owned Redis leases.
 * Upload admission uses a dedicated Redis connection with offline queuing and
 * command replay disabled. A Redis error is always an admission failure.
 */
@Injectable()
export class RedisCapacityLimiter implements OnModuleDestroy {
  private readonly activeLeaseLossHandlers = new Set<() => void>();
  private redisAvailable: boolean;

  constructor(@Inject('UPLOAD_CAPACITY_REDIS_CLIENT') private readonly redis: Redis) {
    this.redisAvailable = redis.status === 'ready';
    // A lease must be invalidated as soon as ioredis observes a broken socket.
    // Heartbeats remain as a second line of defence for lost/expired ownership.
    redis.on('close', this.markRedisUnavailable);
    redis.on('reconnecting', this.markRedisUnavailable);
    redis.on('end', this.markRedisUnavailable);
    redis.on('ready', this.markRedisAvailable);
  }

  private readonly markRedisUnavailable = (): void => {
    this.redisAvailable = false;
    for (const markLeaseLost of this.activeLeaseLossHandlers) markLeaseLost();
  };

  private readonly markRedisAvailable = (): void => {
    this.redisAvailable = true;
  };

  private isRedisAvailable(): boolean {
    return this.redisAvailable && this.redis.status === 'ready';
  }

  private assertRedisAvailable(): void {
    if (!this.isRedisAvailable()) {
      throw new ServiceUnavailableException('Capacity control is temporarily unavailable.');
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.redis.disconnect();
  }

  async acquire(
    resource: string,
    capacity: number,
    leaseMs = 120_000,
    onLost?: () => void,
  ): Promise<RedisCapacityLease | null> {
    if (
      !resource ||
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > 256 ||
      !Number.isInteger(leaseMs) ||
      leaseMs < 1000
    ) {
      throw new ServiceUnavailableException('Capacity limiter is misconfigured.');
    }

    const token = randomUUID();
    const keys = Array.from(
      { length: capacity },
      (_, slot) => `oapi:capacity:${resource}:${slot}`,
    );
    this.assertRedisAvailable();

    let acquiredSlot: number;
    try {
      // One atomic Lua operation avoids partial multi-command reservations and
      // ensures all replicas compete for exactly the same bounded slot set.
      acquiredSlot = Number(await this.redis.eval(
        ACQUIRE_SCRIPT,
        keys.length,
        ...keys,
        token,
        String(leaseMs),
      ));
      // Do not grant a lease if the connection dropped while the reservation
      // command was in flight, even if ioredis delivered a late command result.
      this.assertRedisAvailable();
    } catch {
      throw new ServiceUnavailableException('Capacity control is temporarily unavailable.');
    }

    if (!Number.isInteger(acquiredSlot) || acquiredSlot < 0 || acquiredSlot > capacity) {
      throw new ServiceUnavailableException('Capacity control returned an invalid reservation.');
    }
    if (acquiredSlot === 0) return null;

    const leaseKey = keys[acquiredSlot - 1];
    if (!leaseKey) {
      throw new ServiceUnavailableException('Capacity control returned an invalid reservation key.');
    }

    let released = false;
    let lost = false;
    let renewing = false;
    const markLeaseLost = (): void => {
      if (released || lost) return;
      lost = true;
      onLost?.();
    };
    this.activeLeaseLossHandlers.add(markLeaseLost);

    const heartbeat = setInterval(() => {
      if (released || lost || renewing) return;
      renewing = true;
      void this.redis.eval(RENEW_SCRIPT, 1, leaseKey, token, String(leaseMs))
        .then(result => {
          if (result !== 1) markLeaseLost();
        })
        .catch(() => {
          markLeaseLost();
        })
        .finally(() => { renewing = false; });
    }, Math.max(500, Math.min(2000, Math.floor(leaseMs / 3))));
    heartbeat.unref();

    return {
      assertActive: () => {
        if (!this.isRedisAvailable()) markLeaseLost();
        if (released || lost) {
          throw new ServiceUnavailableException('Capacity lease was lost; the operation was stopped safely.');
        }
      },
      release: async () => {
        if (released) return;
        released = true;
        this.activeLeaseLossHandlers.delete(markLeaseLost);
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
