import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { TrafficControlContext, TrafficControlCounter, TrafficControlDecision, TrafficControlPolicy, TrafficControlCounterStore, TrafficControlPolicySource } from './TrafficControl.types.js';
import { TRAFFIC_CONTROL_COUNTER_STORE, TRAFFIC_CONTROL_POLICY_SOURCE, TrafficControlUnavailableError } from './TrafficControl.types.js';
function digest(value: string): string { return createHash('sha256').update(value).digest('hex').slice(0, 32); }
@Injectable()
export class TrafficControlEngine {
  private readonly serverId = process.env.TRAFFIC_CONTROL_SERVER_ID?.trim() || hostname();
  constructor(
    @Inject(TRAFFIC_CONTROL_COUNTER_STORE) private readonly counters: TrafficControlCounterStore,
    @Inject(TRAFFIC_CONTROL_POLICY_SOURCE) private readonly policies: TrafficControlPolicySource,
  ) {}
  async consume(context: TrafficControlContext): Promise<TrafficControlDecision> {
    const method = context.method ?? '*', route = context.route ?? '*';
    const policies = this.policies.resolve(context.module, context.operation, method, route);
    if (!policies.length) throw new TrafficControlUnavailableError('policy_missing');
    const counters: TrafficControlCounter[] = [];
    const counterPolicyIds: string[] = [];
    for (const policy of policies) {
      const subject = this.resolveSubject(policy, context);
      const scope = policy.scope === 'server' ? this.serverId : 'global';
      const identity = digest([scope, policy.id, policy.module, policy.operation, policy.method ?? '*', policy.route ?? '*', subject].join(':'));
      for (const window of policy.windows) {
        counters.push({
          key: `oapi:traffic:v1:${identity}:${window.windowMs}`,
          limit: window.limit,
          windowMs: window.windowMs,
        });
        counterPolicyIds.push(policy.id);
      }
    }
    const decision = await this.counters.consume(counters);
    const rejectedPolicyId = decision.rejectedCounterIndex === undefined
      ? undefined
      : counterPolicyIds[decision.rejectedCounterIndex];
    return {
      allowed: decision.allowed,
      retryAfterMs: decision.retryAfterMs,
      policyIds: policies.map(policy => policy.id),
      ...(rejectedPolicyId ? { rejectedPolicyId } : {}),
    };
  }
  async assertAllowed(context: TrafficControlContext): Promise<void> {
    const decision = await this.consume(context);
    if (!decision.allowed) {
      const seconds = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
      throw new HttpException({ statusCode: 429, code: 'TRAFFIC_CONTROL_LIMIT_EXCEEDED',
        message: 'Request rate limit exceeded. Retry shortly.', retryAfterSeconds: seconds,
        policyIds: decision.policyIds }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
  async execute<T>(context: TrafficControlContext, work: () => Promise<T>): Promise<T> {
    await this.assertAllowed(context); return work();
  }
  private resolveSubject(policy: TrafficControlPolicy, context: TrafficControlContext): string {
    if (policy.subject === 'server') return 'server';
    if (policy.subject === 'actor') {
      if (!context.actorId) throw new TrafficControlUnavailableError('actor_identity_missing');
      return `actor:${digest(context.actorId)}`;
    }
    return context.ip ? `ip:${digest(context.ip)}` : 'ip:unknown';
  }
}
