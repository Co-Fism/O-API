import type { ClientSession } from 'mongoose';
import type { ReliabilitySignal } from '../Contracts/ReliabilitySignal.js';

export type ReliabilityIncidentStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';

export interface ReliabilityIncident {
  incidentKey: string;
  category: ReliabilitySignal['category'];
  severity: ReliabilitySignal['severity'];
  severityRank: number;
  source: string;
  errorCode: string;
  eventId?: string;
  operationId?: string;
  correlationId?: string;
  tenantId?: string;
  subjectId?: string;
  status: ReliabilityIncidentStatus;
  occurrenceCount: number;
  revision: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  acknowledgedAt: Date | null;
  acknowledgedBy: string | null;
  resolvedAt: Date | null;
}

export type ReliabilityReadScope = { tenantId: string } | { global: true };

export interface ReliabilityIncidentQuery {
  scope: ReliabilityReadScope;
  status?: ReliabilityIncidentStatus;
  category?: ReliabilitySignal['category'];
  minimumSeverity?: ReliabilitySignal['severity'];
  tenantId?: string;
  limit?: number;
}

export interface ReliabilitySignalQuery {
  incidentKey: string;
  scope: ReliabilityReadScope;
  after?: Date;
  tenantId?: string;
  limit?: number;
}


export type ReliabilityIncidentActionType = 'ACKNOWLEDGE' | 'RESOLVE';

export interface ReliabilityIncidentTransitionInput {
  commandId: string;
  incidentKey: string;
  scope: ReliabilityReadScope;
  action: ReliabilityIncidentActionType;
  actorId: string;
  reasonCode: string;
  expectedRevision: number;
  occurredAt?: Date;
}

export interface ReliabilityIncidentAction {
  commandId: string;
  incidentKey: string;
  tenantId?: string;
  action: ReliabilityIncidentActionType;
  actorId: string;
  reasonCode: string;
  fromStatus: ReliabilityIncidentStatus;
  toStatus: ReliabilityIncidentStatus;
  revision: number;
  occurredAt: Date;
}

export interface ReliabilityIncidentTransitionResult {
  duplicate: boolean;
  action: ReliabilityIncidentAction;
}

export interface ReliabilitySignalAppendResult {
  duplicate: boolean;
  incidentKey: string;
}

export interface ReliabilitySignalPersistencePort {
  /** Append the immutable occurrence and update its incident projection atomically. */
  append(signal: ReliabilitySignal, session: ClientSession): Promise<ReliabilitySignalAppendResult>;
  listIncidents(query?: ReliabilityIncidentQuery): Promise<ReliabilityIncident[]>;
  listSignals(query: ReliabilitySignalQuery): Promise<ReliabilitySignal[]>;
  transitionIncident(input: ReliabilityIncidentTransitionInput, session: ClientSession): Promise<ReliabilityIncidentTransitionResult>;
  listIncidentActions(query: ReliabilitySignalQuery): Promise<ReliabilityIncidentAction[]>;
}
