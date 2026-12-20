export type TrafficControlScope = 'server' | 'global';
export type TrafficControlSubject = 'actor' | 'ip' | 'server';
export interface TrafficControlWindow { readonly limit: number; readonly windowMs: number; }
export interface TrafficControlPolicy {
  readonly id: string; readonly module: string; readonly operation: string;
  readonly method?: string; readonly route?: string; readonly enabled: boolean;
  readonly scope: TrafficControlScope; readonly subject: TrafficControlSubject;
  readonly windows: readonly TrafficControlWindow[];
}
export interface TrafficControlContext {
  readonly module: string; readonly operation: string; readonly method?: string; readonly route?: string;
  readonly actorId?: string; readonly ip?: string;
}
export interface TrafficControlDecision { readonly allowed: boolean; readonly retryAfterMs: number; readonly policyIds: readonly string[]; readonly rejectedPolicyId?: string; }
export interface TrafficControlCounter { readonly key: string; readonly limit: number; readonly windowMs: number; }
export interface TrafficControlCounterDecision { readonly allowed: boolean; readonly retryAfterMs: number; readonly rejectedCounterIndex?: number; }
export interface TrafficControlCounterStore { consume(counters: readonly TrafficControlCounter[]): Promise<TrafficControlCounterDecision>; }
export interface TrafficControlPolicySource {
  getVersion(): number;
  resolve(moduleName: string, operation: string, method?: string, route?: string): readonly TrafficControlPolicy[];
}
export const TRAFFIC_CONTROL_COUNTER_STORE = Symbol('TRAFFIC_CONTROL_COUNTER_STORE');
export const TRAFFIC_CONTROL_POLICY_SOURCE = Symbol('TRAFFIC_CONTROL_POLICY_SOURCE');
export type TrafficControlFailureReason =
  | 'redis_not_ready' | 'redis_command_failed' | 'redis_connection_lost'
  | 'redis_invalid_response' | 'policy_missing' | 'actor_identity_missing' | 'unexpected';
export class TrafficControlUnavailableError extends Error {
  constructor(readonly reason: TrafficControlFailureReason) {
    super('Traffic Control cannot make a reliable admission decision.');
    this.name = 'TrafficControlUnavailableError';
  }
}


/** PCC governance contracts only; no local roles or permissions are defined here. */
export type TrafficControlGovernanceAction = 'read' | 'propose' | 'approve' | 'apply' | 'reset';
export interface TrafficControlGovernanceScope { readonly tenantId?: string; readonly serverId?: string; }
export interface TrafficControlGovernanceContext {
  readonly actorId: string;
  readonly scope: TrafficControlGovernanceScope;
}
export interface TrafficControlAuthorizationRequest {
  readonly actorId: string;
  readonly action: TrafficControlGovernanceAction;
  readonly scope: TrafficControlGovernanceScope;
  readonly expectedPolicyVersion?: number;
}
export interface TrafficControlAuthorizationDecision { readonly allowed: boolean; readonly reasonCode?: string; }
export interface TrafficControlPolicyAuthorizationPort {
  authorize(request: TrafficControlAuthorizationRequest): Promise<TrafficControlAuthorizationDecision>;
}
export interface TrafficControlPolicySnapshot {
  readonly version: number;
  readonly scope: TrafficControlGovernanceScope;
  readonly policies: readonly TrafficControlPolicy[];
}
export interface TrafficControlPolicyManagementPort {
  readSnapshot(context: TrafficControlGovernanceContext): Promise<TrafficControlPolicySnapshot>;
  replacePolicies(context: TrafficControlGovernanceContext, expectedVersion: number,
    policies: readonly TrafficControlPolicy[]): Promise<{ readonly version: number }>;
  resetPolicies(context: TrafficControlGovernanceContext, expectedVersion: number): Promise<{ readonly version: number }>;
}
export const TRAFFIC_CONTROL_POLICY_MANAGEMENT_PORT = Symbol('TRAFFIC_CONTROL_POLICY_MANAGEMENT_PORT');
export const TRAFFIC_CONTROL_POLICY_AUTHORIZATION_PORT = Symbol('TRAFFIC_CONTROL_POLICY_AUTHORIZATION_PORT');
