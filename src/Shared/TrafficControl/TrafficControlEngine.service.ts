import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { HttpStatus, Inject, Injectable, OnModuleDestroy, ServiceUnavailableException, HttpException } from '@nestjs/common';
import type { Redis } from 'ioredis';
import type { TrafficControlContext, TrafficControlDecision, TrafficControlPolicy } from './TrafficControl.types.js';
import { TrafficControlPolicyRegistry } from './TrafficControlPolicyRegistry.service.js';

const CONSUME_SCRIPT = [
  'for i = 1, #KEYS do',
  '  local current = tonumber(redis.call("GET", KEYS[i]) or "0")',
  '  local limit = tonumber(ARGV[(i - 1) * 2 + 1])',
  '  if current >= limit then',
  '    local ttl = redis.call("PTTL", KEYS[i])',
  '    if ttl < 0 then ttl = tonumber(ARGV[(i - 1) * 2 + 2]) end',
  '    return {0, ttl}',
  '  end',
  'end',
  'local retry = 0',
  'for i = 1, #KEYS do',
  '  local count = redis.call("INCR", KEYS[i])',
  '  if count == 1 then redis.call("PEXPIRE", KEYS[i], ARGV[(i - 1) * 2 + 2]) end',
  '  local ttl = redis.call("PTTL", KEYS[i])',
  '  if ttl > retry then retry = ttl end',
  'end',
  'return {1, retry}',
].join('\n');

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

@Injectable()
export class TrafficControlEngine implements OnModuleDestroy {
  private readonly serverId = process.env.TRAFFIC_CONTROL_SERVER_ID?.trim() || hostname();

  constructor(
    @Inject('TRAFFIC_CONTROL_REDIS_CLIENT') private readonly redis: Redis,
    private readonly policies: TrafficControlPolicyRegistry,
  ) {}

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async consume(context: TrafficControlContext): Promise<TrafficControlDecision> {
    const policies = this.policies.resolve(context.module, context.operation);
    if (policies.length === 0) return { allowed: true, retryAfterMs: 0, policyIds: [] };

    const keys: string[] = [];
    const args: string[] = [];
    for (const policy of policies) {
      const subject = this.resolveSubject(policy, context);
      const scope = policy.scope === 'server' ? this.serverId : 'global';
      const identity = digest([scope, policy.id, policy.module, policy.operation, subject].join(':'));
      for (const window of policy.windows) {
        keys.push(`oapi:traffic:v1:${identity}:${window.windowMs}`);
        args.push(String(window.limit), String(window.windowMs));
      }
    }

    if (this.redis.status !== 'ready') {
      throw new ServiceUnavailableException('Traffic control is temporarily unavailable.');
    }

    let result: unknown;
    try {
      result = await this.redis.eval(CONSUME_SCRIPT, keys.length, ...keys, ...args);
      if (this.redis.status !== 'ready') {
        throw new ServiceUnavailableException('Traffic control is temporarily unavailable.');
      }
    } catch {
      throw new ServiceUnavailableException('Traffic control is temporarily unavailable.');
    }
    if (!Array.isArray(result) || result.length < 2) {
      throw new ServiceUnavailableException('Traffic control returned an invalid decision.');
    }
    const allowed = Number(result[0]) === 1;
    const retryAfterMs = Math.max(0, Number(result[1]) || 0);
    return {
      allowed,
      retryAfterMs,
      policyIds: policies.map(policy => policy.id),
    };
  }

  async assertAllowed(context: TrafficControlContext): Promise<void> {
    const decision = await this.consume(context);
    if (!decision.allowed) {
      const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
      throw new HttpException({
        statusCode: 429,
        code: 'TRAFFIC_CONTROL_LIMIT_EXCEEDED',
        message: 'Request rate limit exceeded. Retry shortly.',
        retryAfterSeconds: seconds,
        policyIds: decision.policyIds,
      }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async execute<T>(context: TrafficControlContext, work: () => Promise<T>): Promise<T> {
    await this.assertAllowed(context);
    return work();
  }

  private resolveSubject(policy: TrafficControlPolicy, context: TrafficControlContext): string {
    if (policy.subject === 'server') return 'server';
    if (policy.subject === 'actor') {
      if (!context.actorId) throw new ServiceUnavailableException('Actor identity is required by Traffic Control.');
      return `actor:${digest(context.actorId)}`;
    }
    return context.ip ? `ip:${digest(context.ip)}` : 'ip:unknown';
  }
}
