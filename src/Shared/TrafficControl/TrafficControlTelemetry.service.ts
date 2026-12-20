import { Injectable } from '@nestjs/common';
import type { TrafficControlFailureReason } from './TrafficControl.types.js';

export type TrafficControlOutcome = 'allowed' | 'rejected' | 'unavailable';
const MODULES = ['address', 'user', 'product', 'category', 'cart', 'order', 'payment', 'review', 'wallet', 'auth', 'notification', 'support', 'seller', 'eps', 'monitoring', 'system', 'other'] as const;
type ModuleName = typeof MODULES[number];
type Counts = { allowed: number; rejected: number; unavailable: number };

/** Fixed-cardinality counters only: no IPs, actor IDs, route params, or per-request writes. */
@Injectable()
export class TrafficControlTelemetry {
  private readonly counts: Record<ModuleName, Counts> = Object.fromEntries(MODULES.map(module => [module, { allowed: 0, rejected: 0, unavailable: 0 }])) as Record<ModuleName, Counts>;
  private readonly policyRejections = new Map<string, number>();
  private readonly failures: Record<TrafficControlFailureReason, number> = {
    redis_not_ready: 0, redis_command_failed: 0, redis_connection_lost: 0,
    redis_invalid_response: 0, policy_missing: 0, actor_identity_missing: 0, unexpected: 0,
  };
  record(moduleName: string, outcome: TrafficControlOutcome): void {
    const key = (MODULES as readonly string[]).includes(moduleName) ? moduleName as ModuleName : 'other';
    this.counts[key][outcome] = Math.min(Number.MAX_SAFE_INTEGER, this.counts[key][outcome] + 1);
  }
  recordPolicyRejection(policyId?: string): void {
    if (!policyId || !/^[a-z0-9][a-z0-9._-]{1,95}$/i.test(policyId)) return;
    if (!this.policyRejections.has(policyId) && this.policyRejections.size >= 500) return;
    this.policyRejections.set(policyId, Math.min(Number.MAX_SAFE_INTEGER, (this.policyRejections.get(policyId) ?? 0) + 1));
  }
  policyRejectionSnapshot(): Readonly<Record<string, number>> {
    return Object.freeze(Object.fromEntries(
      [...this.policyRejections.entries()].sort(([left], [right]) => left.localeCompare(right)),
    ));
  }
  recordFailure(reason: TrafficControlFailureReason): void {
    this.failures[reason] = Math.min(Number.MAX_SAFE_INTEGER, this.failures[reason] + 1);
  }
  snapshot(): Readonly<Record<ModuleName, Readonly<Counts>>> {
    return Object.freeze(Object.fromEntries(MODULES.map(module => [module, Object.freeze({ ...this.counts[module] })]))) as Readonly<Record<ModuleName, Readonly<Counts>>>;
  }
  failureSnapshot(): Readonly<Record<TrafficControlFailureReason, number>> {
    return Object.freeze({ ...this.failures });
  }
}
