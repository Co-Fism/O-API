import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { HttpException, HttpStatus, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type {
  TrafficControlContext,
  TrafficControlCounter,
  TrafficControlDecision,
  TrafficControlPolicy,
  TrafficControlCounterStore,
  TrafficControlPolicySource,
} from './TrafficControl.types.js';
import { TRAFFIC_CONTROL_COUNTER_STORE, TRAFFIC_CONTROL_POLICY_SOURCE } from './TrafficControl.types.js';

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/**
 * Policy-driven admission engine. It has no MongoDB/Redis implementation
 * dependency: distributed counters and policy sources are replaceable ports.
 */
@Injectable()
export class TrafficControlEngine {
  private readonly serverId = process.env.TRAFFIC_CONTROL_SERVER_ID?.trim() || hostname();

  constructor(
    @Inject(TRAFFIC_CONTROL_COUNTER_STORE) private readonly counters: TrafficControlCounterStore,
    @Inject(TRAFFIC_CONTROL_POLICY_SOURCE) private readonly policies: TrafficControlPolicySource,
  ) {}

  async consume(context: TrafficControlContext): Promise<TrafficControlDecision> {
    const policies = this.policies.resolve(context.module, context.operation);
    if (policies.length === 0) {
      throw new ServiceUnavailableException('Traffic Control has no applicable admission policy.');
    }

    const counters: TrafficControlCounter[] = [];
    for (const policy of policies) {
      const subject = this.resolveSubject(policy, context);
      const scope = policy.scope === 'server' ? this.serverId : 'global';
      const identity = digest([scope, policy.id, policy.module, policy.operation, subject].join(':'));
      for (const window of policy.windows) {
        counters.push({
          key: `oapi:traffic:v1:${identity}:${window.windowMs}`,
          limit: window.limit,
          windowMs: window.windowMs,
        });
      }
    }

    const decision = await this.counters.consume(counters);
    return {
      allowed: decision.allowed,
      retryAfterMs: decision.retryAfterMs,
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
      if (!context.actorId) {
        throw new ServiceUnavailableException('Actor identity is required by the active Traffic Control policy.');
      }
      return `actor:${digest(context.actorId)}`;
    }
    return context.ip ? `ip:${digest(context.ip)}` : 'ip:unknown';
  }
}
