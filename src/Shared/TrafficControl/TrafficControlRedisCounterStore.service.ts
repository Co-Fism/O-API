import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { TrafficControlCounter, TrafficControlCounterDecision, TrafficControlCounterStore } from './TrafficControl.types.js';
import { TrafficControlUnavailableError } from './TrafficControl.types.js';

const CONSUME_SCRIPT = [
  'for i = 1, #KEYS do',
  '  local current = tonumber(redis.call("GET", KEYS[i]) or "0")',
  '  local limit = tonumber(ARGV[(i - 1) * 2 + 1])',
  '  if current >= limit then',
  '    local ttl = redis.call("PTTL", KEYS[i])',
  '    if ttl < 0 then',
  '      ttl = tonumber(ARGV[(i - 1) * 2 + 2])',
  '      redis.call("PEXPIRE", KEYS[i], ttl)',
  '    end',
  '    return {0, ttl, i - 1}',
  '  end',
  'end',
  'local retry = 0',
  'for i = 1, #KEYS do',
  '  redis.call("INCR", KEYS[i])',
  '  local ttl = redis.call("PTTL", KEYS[i])',
  '  if ttl < 0 then',
  '    ttl = tonumber(ARGV[(i - 1) * 2 + 2])',
  '    redis.call("PEXPIRE", KEYS[i], ttl)',
  '  end',
  '  if ttl > retry then retry = ttl end',
  'end',
  'return {1, retry}',
].join('\n');

/** Distributed atomic counter adapter; replaceable without changing the engine or modules. */
@Injectable()
export class TrafficControlRedisCounterStore implements TrafficControlCounterStore, OnModuleDestroy {
  constructor(@Inject('TRAFFIC_CONTROL_REDIS_CLIENT') private readonly redis: Redis) {}

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async consume(counters: readonly TrafficControlCounter[]): Promise<TrafficControlCounterDecision> {
    if (counters.length === 0) return { allowed: true, retryAfterMs: 0 };
    if (this.redis.status !== 'ready') {
      throw new TrafficControlUnavailableError('redis_not_ready');
    }

    const keys = counters.map(counter => counter.key);
    const args = counters.flatMap(counter => [String(counter.limit), String(counter.windowMs)]);
    let result: unknown;
    try {
      result = await this.redis.eval(CONSUME_SCRIPT, keys.length, ...keys, ...args);
      if (this.redis.status !== 'ready') {
        throw new TrafficControlUnavailableError('redis_connection_lost');
      }
    } catch (error) {
      if (error instanceof TrafficControlUnavailableError) throw error;
      throw new TrafficControlUnavailableError('redis_command_failed');
    }

    if (!Array.isArray(result) || result.length < 2 ||
        ![0, 1].includes(Number(result[0])) || !Number.isFinite(Number(result[1]))) {
      throw new TrafficControlUnavailableError('redis_invalid_response');
    }
    const allowed = Number(result[0]) === 1;
    const rejectedCounterIndex = result[2] === undefined ? undefined : Number(result[2]);
    if (!allowed && (!Number.isSafeInteger(rejectedCounterIndex) ||
        (rejectedCounterIndex as number) < 0 || (rejectedCounterIndex as number) >= keys.length)) {
      throw new TrafficControlUnavailableError('redis_invalid_response');
    }
    return {
      allowed,
      retryAfterMs: Math.max(0, Number(result[1])),
      ...(!allowed ? { rejectedCounterIndex: rejectedCounterIndex as number } : {}),
    };
  }
}
