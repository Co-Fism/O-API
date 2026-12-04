import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import {
  ReliabilitySignalSchema,
  reliabilitySeverityRank,
  type ReliabilitySignal,
} from '../Contracts/ReliabilitySignal.js';
import { MongoReliabilityAlertOutbox } from './MongoReliabilityAlertOutbox.js';
import type {
  ReliabilityIncident,
  ReliabilityIncidentQuery,
  ReliabilitySignalAppendResult,
  ReliabilitySignalPersistencePort,
  ReliabilitySignalQuery,
  ReliabilityIncidentAction,
  ReliabilityIncidentStatus,
  ReliabilityIncidentTransitionInput,
  ReliabilityIncidentTransitionResult,
} from './ReliabilitySignalPersistencePort.js';

const SIGNALS = 'shared_reliability_signals';
const INCIDENTS = 'shared_reliability_incidents';
const ACTIONS = 'shared_reliability_incident_actions';
type StoredIncidentAction = ReliabilityIncidentAction & { actionHash: string };

type StoredSignal = ReliabilitySignal & { signalHash: string; occurredAtDate: Date };

function canonical(value: unknown): string {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map(key => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}

function hashSignal(signal: ReliabilitySignal): string {
  return createHash('sha256').update(canonical(signal), 'utf8').digest('hex');
}

function severityFromRank(rank: number): ReliabilitySignal['severity'] {
  if (rank >= 40) return 'CRITICAL';
  if (rank >= 30) return 'ERROR';
  if (rank >= 20) return 'WARNING';
  return 'INFO';
}

@Injectable()
export class MongoReliabilitySignalStore implements ReliabilitySignalPersistencePort {
  private readonly signals: ReturnType<Connection['collection']>;
  private readonly incidents: ReturnType<Connection['collection']>;
  private readonly actions: ReturnType<Connection['collection']>;
  private readonly alertOutbox: MongoReliabilityAlertOutbox;

  constructor(@InjectConnection() connection: Connection) {
    this.signals = connection.collection(SIGNALS);
    this.incidents = connection.collection(INCIDENTS);
    this.actions = connection.collection(ACTIONS);
    this.alertOutbox = new MongoReliabilityAlertOutbox(connection);
  }

  async ensureIndexes(): Promise<void> {
    await this.alertOutbox.ensureIndexes();
    await this.signals.createIndex(
      { signalId: 1 },
      { unique: true, name: 'uniq_shared_reliability_signal_id' },
    );
    await this.signals.createIndex(
      { incidentKey: 1, occurredAtDate: 1, signalId: 1 },
      { name: 'shared_reliability_incident_history_v2_idx' },
    );
    await this.signals.createIndex(
      { tenantId: 1, occurredAtDate: -1 },
      { name: 'shared_reliability_tenant_history_v2_idx', sparse: true },
    );
    await this.incidents.createIndex(
      { incidentKey: 1 },
      { unique: true, name: 'uniq_shared_reliability_incident_key' },
    );
    await this.incidents.createIndex(
      { status: 1, severityRank: -1, lastSeenAt: -1 },
      { name: 'shared_reliability_open_incidents_idx' },
    );
    await this.incidents.createIndex(
      { tenantId: 1, status: 1, severityRank: -1, lastSeenAt: -1 },
      { name: 'shared_reliability_tenant_incidents_idx', sparse: true },
    );
    await this.actions.createIndex({ commandId: 1 }, { unique: true, name: 'uniq_shared_reliability_action_command' });
    await this.actions.createIndex({ incidentKey: 1, occurredAt: 1, commandId: 1 }, { name: 'shared_reliability_incident_actions_history' });
    await this.actions.createIndex({ tenantId: 1, occurredAt: -1 }, { name: 'shared_reliability_tenant_actions_history', sparse: true });
  }

  async findBySignalId(signalId: string): Promise<ReliabilitySignal | null> {
    if (!/^[0-9a-f-]{36}$/i.test(signalId)) throw new TypeError('RELIABILITY_SIGNAL_ID_INVALID');
    const row = await this.signals.findOne(
      { signalId },
      { projection: { _id: 0, signalHash: 0, occurredAtDate: 0 } },
    ) as unknown as ReliabilitySignal | null;
    return row;
  }

  async append(signalInput: ReliabilitySignal, session: ClientSession): Promise<ReliabilitySignalAppendResult> {
    if (!session || !session.inTransaction()) {
      throw new Error('SHARED_RELIABILITY_APPEND_REQUIRES_ACTIVE_TRANSACTION');
    }
    const signal = ReliabilitySignalSchema.parse(signalInput) as ReliabilitySignal;
    const signalHash = hashSignal(signal);
    const existing = await this.signals.findOne(
      { signalId: signal.signalId },
      { session },
    ) as unknown as StoredSignal | null;

    if (existing) {
      if (existing.signalHash !== signalHash) {
        throw new Error('SHARED_RELIABILITY_SIGNAL_IDENTITY_CONFLICT');
      }
      return { duplicate: true, incidentKey: signal.incidentKey };
    }

    const occurredAt = new Date(signal.occurredAt);
    const priorIncident = await this.incidents.findOne(
      { incidentKey: signal.incidentKey },
      { session, projection: { severityRank: 1, status: 1, revision: 1 } },
    ) as unknown as { severityRank?: number; status?: ReliabilityIncident['status']; revision?: number } | null;
    const nextRevision = (priorIncident?.revision ?? 0) + 1;
    const severityRank = reliabilitySeverityRank(signal.severity);
    const effectiveSeverityRank = Math.max(severityRank, priorIncident?.severityRank ?? 0);
    const shouldAlert = effectiveSeverityRank >= reliabilitySeverityRank('ERROR') &&
      (!priorIncident || severityRank > (priorIncident.severityRank ?? 0) || priorIncident.status !== 'OPEN');
    const stored: StoredSignal = { ...signal, signalHash, occurredAtDate: occurredAt };
    await this.signals.insertOne(stored as never, { session });

    const incidentUpdate: Record<string, unknown> = {
      $setOnInsert: {
        incidentKey: signal.incidentKey,
        category: signal.category,
        source: signal.source,
        errorCode: signal.errorCode,
        ...(signal.eventId ? { eventId: signal.eventId } : {}),
        ...(signal.operationId ? { operationId: signal.operationId } : {}),
        ...(signal.correlationId ? { correlationId: signal.correlationId } : {}),
        ...(signal.tenantId ? { tenantId: signal.tenantId } : {}),
        ...(signal.subjectId ? { subjectId: signal.subjectId } : {}),
        firstSeenAt: occurredAt,
      },
      $inc: { occurrenceCount: 1, revision: 1 },
      $max: {
        severityRank: reliabilitySeverityRank(signal.severity),
        lastSeenAt: occurredAt,
      },
      $set: {
        status: 'OPEN',
        acknowledgedAt: null,
        acknowledgedBy: null,
        resolvedAt: null,
      },
    };
    await this.incidents.updateOne(
      { incidentKey: signal.incidentKey },
      incidentUpdate as never,
      { upsert: true, session },
    );
    if (shouldAlert) {
      const alertId = createHash('sha256')
        .update(signal.incidentKey + ':' + String(nextRevision), 'utf8')
        .digest('hex');
      await this.alertOutbox.enqueue({
        alertId,
        incidentKey: signal.incidentKey,
        ...(signal.tenantId ? { tenantId: signal.tenantId } : {}),
        category: signal.category,
        severity: severityFromRank(effectiveSeverityRank) as 'ERROR' | 'CRITICAL',
        source: signal.source,
        errorCode: signal.errorCode,
        incidentRevision: nextRevision,
        occurredAt,
      }, session);
    }
    return { duplicate: false, incidentKey: signal.incidentKey };
  }

  async transitionIncident(
    input: ReliabilityIncidentTransitionInput,
    session: ClientSession,
  ): Promise<ReliabilityIncidentTransitionResult> {
    if (!session || !session.inTransaction()) {
      throw new Error('SHARED_RELIABILITY_TRANSITION_REQUIRES_ACTIVE_TRANSACTION');
    }
    if (!['ACKNOWLEDGE', 'RESOLVE'].includes(input.action) ||
        !input.scope ||
        !/^[0-9a-f-]{36}$/i.test(input.commandId) ||
        !/^[a-f0-9]{64}$/.test(input.incidentKey) ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(input.actorId) ||
        !/^[A-Z0-9_.-]{1,100}$/.test(input.reasonCode) ||
        !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new TypeError('RELIABILITY_INCIDENT_TRANSITION_INPUT_INVALID');
    }
    const tenantId = 'tenantId' in input.scope ? input.scope.tenantId : undefined;
    if ('tenantId' in input.scope && (typeof tenantId !== 'string' || !tenantId || tenantId.length > 128)) {
      throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
    }
    const fromStatus: ReliabilityIncidentStatus = input.action === 'ACKNOWLEDGE' ? 'OPEN' : 'ACKNOWLEDGED';
    const toStatus: ReliabilityIncidentStatus = input.action === 'ACKNOWLEDGE' ? 'ACKNOWLEDGED' : 'RESOLVED';
    const occurredAt = input.occurredAt ?? new Date();
    if (!(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime())) {
      throw new TypeError('RELIABILITY_INCIDENT_ACTION_TIMESTAMP_INVALID');
    }
    const identity = {
      commandId: input.commandId,
      incidentKey: input.incidentKey,
      ...(tenantId ? { tenantId } : {}),
      action: input.action,
      actorId: input.actorId,
      reasonCode: input.reasonCode,
      fromStatus,
      toStatus,
      revision: input.expectedRevision + 1,
    };
    const actionHash = createHash('sha256').update(canonical(identity), 'utf8').digest('hex');
    const existing = await this.actions.findOne({ commandId: input.commandId }, { session }) as unknown as StoredIncidentAction | null;
    if (existing) {
      if (existing.actionHash !== actionHash) throw new Error('SHARED_RELIABILITY_ACTION_IDENTITY_CONFLICT');
      const { actionHash: _hash, ...action } = existing;
      return { duplicate: true, action };
    }

    const incidentFilter: Record<string, unknown> = { incidentKey: input.incidentKey };
    if ('tenantId' in input.scope) incidentFilter.tenantId = tenantId;
    else if ('global' in input.scope && input.scope.global === true) {
      incidentFilter.$or = [{ tenantId: { $exists: false } }, { tenantId: null }];
    } else {
      throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    }
    const incident = await this.incidents.findOne(incidentFilter as never, { session }) as unknown as {
      status: ReliabilityIncident['status']; revision: number;
    } | null;
    if (!incident) throw new Error('SHARED_RELIABILITY_INCIDENT_NOT_FOUND');
    if (incident.revision !== input.expectedRevision) throw new Error('SHARED_RELIABILITY_INCIDENT_REVISION_CONFLICT');
    if (incident.status !== fromStatus) throw new Error('SHARED_RELIABILITY_INCIDENT_STATE_CONFLICT');

    const action: StoredIncidentAction = { ...identity, occurredAt, actionHash };
    await this.actions.insertOne(action as never, { session });
    const update = await this.incidents.updateOne(
      { ...incidentFilter, status: fromStatus, revision: input.expectedRevision } as never,
      {
        $set: input.action === 'ACKNOWLEDGE'
          ? { status: toStatus, acknowledgedAt: occurredAt, acknowledgedBy: input.actorId, resolvedAt: null }
          : { status: toStatus, resolvedAt: occurredAt },
        $inc: { revision: 1 },
      } as never,
      { session },
    );
    if (update.matchedCount !== 1) throw new Error('SHARED_RELIABILITY_INCIDENT_REVISION_CONFLICT');
    const { actionHash: _hash, ...publicAction } = action;
    return { duplicate: false, action: publicAction };
  }

  async listIncidentActions(query: ReliabilitySignalQuery): Promise<ReliabilityIncidentAction[]> {
    if (!/^[a-f0-9]{64}$/.test(query.incidentKey)) throw new TypeError('RELIABILITY_INCIDENT_KEY_INVALID');
    const limit = query.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new TypeError('RELIABILITY_ACTION_QUERY_LIMIT_INVALID');
    const filter: Record<string, unknown> = { incidentKey: query.incidentKey };
    if (!query.scope) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    if ('tenantId' in query.scope) {
      if (typeof query.scope.tenantId !== 'string' || !query.scope.tenantId || query.scope.tenantId.length > 128) throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
      filter.tenantId = query.scope.tenantId;
    } else {
      if (query.scope.global !== true) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
      filter.$or = [{ tenantId: { $exists: false } }, { tenantId: null }];
    }
    if (query.after) filter.occurredAt = { $gt: query.after };
    const rows = await this.actions.find(filter as never, { projection: { _id: 0, actionHash: 0 } })
      .sort({ occurredAt: 1, commandId: 1 }).limit(limit).toArray();
    return rows as unknown as ReliabilityIncidentAction[];
  }

  async listIncidents(query: ReliabilityIncidentQuery): Promise<ReliabilityIncident[]> {
    if (!query?.scope) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    const limit = query.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError('RELIABILITY_INCIDENT_QUERY_LIMIT_INVALID');
    }
    const filter: Record<string, unknown> = {};
    if ('tenantId' in query.scope) {
      if (typeof query.scope.tenantId !== 'string' || !query.scope.tenantId || query.scope.tenantId.length > 128) throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
      filter.tenantId = query.scope.tenantId;
    } else if ('global' in query.scope && query.scope.global === true) {
      filter.$or = [{ tenantId: { $exists: false } }, { tenantId: null }];
    } else {
      throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    }
    if (query.status) filter.status = query.status;
    if (query.category) filter.category = query.category;
    if (query.minimumSeverity) {
      filter.severityRank = { $gte: reliabilitySeverityRank(query.minimumSeverity) };
    }
    const rows = await this.incidents.find(filter as never, { projection: { _id: 0 } })
      .sort({ severityRank: -1, lastSeenAt: -1, incidentKey: 1 })
      .limit(limit)
      .toArray() as unknown as Array<Record<string, unknown>>;
    return rows.map(row => ({
      ...row,
      severity: severityFromRank(Number(row.severityRank)),
    })) as unknown as ReliabilityIncident[];
  }

  async listSignals(query: ReliabilitySignalQuery): Promise<ReliabilitySignal[]> {
    if (!/^[a-f0-9]{64}$/.test(query.incidentKey)) {
      throw new TypeError('RELIABILITY_INCIDENT_KEY_INVALID');
    }
    const limit = query.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError('RELIABILITY_SIGNAL_QUERY_LIMIT_INVALID');
    }
    if (query.after && !Number.isFinite(query.after.getTime())) {
      throw new TypeError('RELIABILITY_SIGNAL_QUERY_CURSOR_INVALID');
    }
    const filter: Record<string, unknown> = { incidentKey: query.incidentKey };
    if (!query.scope) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    if ('tenantId' in query.scope) {
      if (typeof query.scope.tenantId !== 'string' || !query.scope.tenantId || query.scope.tenantId.length > 128) throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
      filter.tenantId = query.scope.tenantId;
    } else {
      if (query.scope.global !== true) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
      filter.$or = [{ tenantId: { $exists: false } }, { tenantId: null }];
    }
    if (query.after) filter.occurredAtDate = { $gt: query.after };
    const rows = await this.signals.find(filter as never, {
      projection: { _id: 0, signalHash: 0, occurredAtDate: 0 },
    })
      .sort({ occurredAtDate: 1, signalId: 1 })
      .limit(limit)
      .toArray() as unknown as StoredSignal[];
    return rows as unknown as ReliabilitySignal[];
  }
}
