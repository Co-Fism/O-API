export type TrafficControlScope = 'server' | 'global';
export type TrafficControlSubject = 'actor' | 'ip' | 'server';

export interface TrafficControlWindow {
  readonly limit: number;
  readonly windowMs: number;
}

export interface TrafficControlPolicy {
  readonly id: string;
  readonly module: string;
  readonly operation: string;
  readonly enabled: boolean;
  readonly scope: TrafficControlScope;
  readonly subject: TrafficControlSubject;
  readonly windows: readonly TrafficControlWindow[];
}

export interface TrafficControlContext {
  readonly module: string;
  readonly operation: string;
  readonly actorId?: string;
  readonly ip?: string;
}

export interface TrafficControlDecision {
  readonly allowed: boolean;
  readonly retryAfterMs: number;
  readonly policyIds: readonly string[];
}

export interface TrafficControlCounter {
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
}

export interface TrafficControlCounterDecision {
  readonly allowed: boolean;
  readonly retryAfterMs: number;
}

export interface TrafficControlCounterStore {
  consume(counters: readonly TrafficControlCounter[]): Promise<TrafficControlCounterDecision>;
}

export interface TrafficControlPolicySource {
  getVersion(): number;
  resolve(moduleName: string, operation: string): readonly TrafficControlPolicy[];
}

export const TRAFFIC_CONTROL_COUNTER_STORE = Symbol('TRAFFIC_CONTROL_COUNTER_STORE');
export const TRAFFIC_CONTROL_POLICY_SOURCE = Symbol('TRAFFIC_CONTROL_POLICY_SOURCE');
