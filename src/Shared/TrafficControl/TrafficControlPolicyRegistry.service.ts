import { Injectable } from '@nestjs/common';
import type { TrafficControlPolicy } from './TrafficControl.types.js';

const DEFAULT_POLICIES: readonly TrafficControlPolicy[] = [
  {
    id: 'default-http-per-server',
    module: '*',
    operation: '*',
    enabled: true,
    scope: 'server',
    subject: 'ip',
    windows: [
      { limit: 10, windowMs: 1_000 },
      { limit: 100, windowMs: 60_000 },
      { limit: 1_000, windowMs: 3_600_000 },
    ],
  },
];

function validatePolicy(policy: TrafficControlPolicy): void {
  if (!/^[a-z0-9][a-z0-9._-]{1,95}$/i.test(policy.id)) {
    throw new Error('Traffic Control policy id is invalid.');
  }
  if (typeof policy.enabled !== 'boolean' ||
      !/^[a-z0-9*][a-z0-9._*-]{0,63}$/i.test(policy.module) ||
      !/^[a-z0-9*][a-z0-9._*-]{0,63}$/i.test(policy.operation) ||
      !['server', 'global'].includes(policy.scope) ||
      !['actor', 'ip', 'server'].includes(policy.subject) ||
      !Array.isArray(policy.windows) || policy.windows.length === 0 || policy.windows.length > 5) {
    throw new Error('Traffic Control policy is incomplete.');
  }
  const durations = new Set<number>();
  for (const window of policy.windows) {
    if (!Number.isSafeInteger(window.limit) || window.limit < 1 ||
        !Number.isSafeInteger(window.windowMs) || window.windowMs < 100 || window.windowMs > 2_592_000_000 || window.limit > 1_000_000 || durations.has(window.windowMs)) {
      throw new Error('Traffic Control policy window is invalid.');
    }
    durations.add(window.windowMs);
  }
}

/**
 * Process-local, immutable policy snapshot. PCC can later become the policy
 * source and publish versioned snapshots without coupling domain modules to PCC.
 */
@Injectable()
export class TrafficControlPolicyRegistry {
  private policies: readonly TrafficControlPolicy[] = DEFAULT_POLICIES;
  private version = 1;

  getVersion(): number {
    return this.version;
  }

  resolve(moduleName: string, operation: string): readonly TrafficControlPolicy[] {
    const exact = this.policies.filter(policy =>
      policy.enabled &&
      (policy.module === moduleName || policy.module === '*') &&
      (policy.operation === operation || policy.operation === '*'),
    );
    const mostSpecific = exact.filter(policy =>
      policy.module === moduleName && policy.operation === operation,
    );
    if (mostSpecific.length) return mostSpecific;
    const moduleSpecific = exact.filter(policy =>
      policy.module === moduleName && policy.operation === '*',
    );
    if (moduleSpecific.length) return moduleSpecific;
    const operationSpecific = exact.filter(policy =>
      policy.module === '*' && policy.operation === operation,
    );
    if (operationSpecific.length) return operationSpecific;
    return exact.filter(policy => policy.module === '*' && policy.operation === '*');
  }

  replacePolicies(next: readonly TrafficControlPolicy[], expectedVersion: number): number {
    if (expectedVersion !== this.version) {
      throw new Error('Traffic Control policy version conflict.');
    }
    if (next.length > 100) throw new Error('Traffic Control supports at most 100 active policies per snapshot.');
    if (!next.some(policy => policy.enabled && policy.module === '*' && policy.operation === '*')) {
      throw new Error('An enabled catch-all Traffic Control policy is required.');
    }
    const ids = new Set<string>();
    for (const policy of next) {
      validatePolicy(policy);
      if (ids.has(policy.id)) throw new Error('Traffic Control policy ids must be unique.');
      ids.add(policy.id);
    }
    this.policies = Object.freeze(next.map(policy => Object.freeze({
      ...policy,
      windows: Object.freeze(policy.windows.map(window => Object.freeze({ ...window }))),
    })));
    this.version += 1;
    return this.version;
  }
}
