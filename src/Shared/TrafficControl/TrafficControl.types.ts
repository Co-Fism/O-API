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
