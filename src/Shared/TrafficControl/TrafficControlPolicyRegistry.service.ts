import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { TrafficControlPolicy } from './TrafficControl.types.js';
import { TrafficControlResourceDiscovery } from './TrafficControlResourceDiscovery.service.js';
import { createDefaultTrafficControlPolicies, routePatternMatches } from './TrafficControl.route-policies.js';

function validatePolicy(policy: TrafficControlPolicy): void {
  const method = policy.method ?? '*', route = policy.route ?? '*';
  if (!/^[a-z0-9][a-z0-9._-]{1,95}$/i.test(policy.id)) throw new Error('Traffic Control policy id is invalid.');
  if (typeof policy.enabled !== 'boolean' ||
      !/^[a-z0-9*][a-z0-9._*-]{0,63}$/i.test(policy.module) ||
      !/^[a-z0-9*][a-z0-9._*-]{0,63}$/i.test(policy.operation) ||
      !/^(\*|GET|POST|PUT|PATCH|DELETE|HEAD)$/i.test(method) ||
      typeof route !== 'string' || (route !== '*' && !/^\/(?:[a-zA-Z0-9:_*-]+\/?)*$/.test(route)) ||
      !['server', 'global'].includes(policy.scope) || !['actor', 'ip', 'server'].includes(policy.subject) ||
      !Array.isArray(policy.windows) || policy.windows.length === 0 || policy.windows.length > 5) {
    throw new Error('Traffic Control policy is incomplete.');
  }
  const durations = new Set<number>();
  for (const window of policy.windows) {
    if (!Number.isSafeInteger(window.limit) || window.limit < 1 ||
        !Number.isSafeInteger(window.windowMs) || window.windowMs < 100 || window.windowMs > 2_592_000_000 ||
        window.limit > 1_000_000 || durations.has(window.windowMs)) throw new Error('Traffic Control policy window is invalid.');
    durations.add(window.windowMs);
  }
}

@Injectable()
export class TrafficControlPolicyRegistry implements OnModuleInit {
  private readonly logger = new Logger(TrafficControlPolicyRegistry.name);
  private policies: readonly TrafficControlPolicy[];
  private version = 1;
  private profile: ReturnType<TrafficControlResourceDiscovery['discover']>;
  constructor(
    @Inject(TrafficControlResourceDiscovery)
    private readonly resources: TrafficControlResourceDiscovery = new TrafficControlResourceDiscovery(),
  ) {
    this.profile = resources.discover();
    this.policies = createDefaultTrafficControlPolicies(this.profile);
  }
  onModuleInit(): void {
    this.logger.log(JSON.stringify({
      event: 'traffic_control.ready',
      ...this.getOperationalSnapshot(),
    }));
  }
  getVersion(): number { return this.version; }
  getResourceProfile() { return this.profile; }
  getOperationalSnapshot() {
    return Object.freeze({
      version: this.version,
      resourceProfile: this.profile,
      policyCount: this.policies.length,
      policies: Object.freeze(this.policies.map(policy => Object.freeze({
        id: policy.id,
        module: policy.module,
        operation: policy.operation,
        method: policy.method ?? '*',
        route: policy.route ?? '*',
        enabled: policy.enabled,
        scope: policy.scope,
        subject: policy.subject,
        windows: Object.freeze(policy.windows.map(window => Object.freeze({
          limit: window.limit,
          windowMs: window.windowMs,
        }))),
      }))),
    });
  }
  resolve(moduleName: string, operation: string, method = '*', route = '*'): readonly TrafficControlPolicy[] {
    return this.policies.filter(policy => policy.enabled &&
      (policy.module === moduleName || policy.module === '*') &&
      (policy.operation === operation || policy.operation === '*') &&
      ((policy.method ?? '*') === method || (policy.method ?? '*') === '*') &&
      routePatternMatches(policy.route ?? '*', route));
  }
  refreshDetectedProfile() {
    const nextProfile = this.resources.discover();
    const nextPolicies = createDefaultTrafficControlPolicies(nextProfile);
    this.assertValidSnapshot(nextPolicies);
    this.policies = Object.freeze(nextPolicies.map(policy => Object.freeze({
      ...policy, windows: Object.freeze(policy.windows.map(window => Object.freeze({ ...window }))),
    })));
    this.profile = nextProfile;
    this.version += 1;
    return Object.freeze({ version: this.version, profile: this.profile });
  }
  replacePolicies(next: readonly TrafficControlPolicy[], expectedVersion: number): number {
    if (expectedVersion !== this.version) throw new Error('Traffic Control policy version conflict.');
    this.assertValidSnapshot(next);
    this.policies = Object.freeze(next.map(policy => Object.freeze({
      ...policy, windows: Object.freeze(policy.windows.map(window => Object.freeze({ ...window }))),
    })));
    this.version += 1;
    return this.version;
  }
  private assertValidSnapshot(next: readonly TrafficControlPolicy[]): void {
    if (next.length > 500) throw new Error('Traffic Control supports at most 500 policies per snapshot.');
    const hasServerCatchAll = (subject: 'ip' | 'server') => next.some(policy =>
      policy.enabled && policy.module === '*' && policy.operation === '*' &&
      (policy.method ?? '*') === '*' && (policy.route ?? '*') === '*' &&
      policy.scope === 'server' && policy.subject === subject,
    );
    if (!hasServerCatchAll('ip') || !hasServerCatchAll('server')) {
      throw new Error('Enabled server-scoped per-IP and aggregate catch-all policies are required.');
    }
    const ids = new Set<string>();
    for (const policy of next) {
      validatePolicy(policy);
      if (ids.has(policy.id)) throw new Error('Traffic Control policy ids must be unique.');
      ids.add(policy.id);
    }
  }
}
