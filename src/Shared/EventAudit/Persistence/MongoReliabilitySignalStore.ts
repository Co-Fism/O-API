import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';
import {
  ReliabilitySignalSchema,
  reliabilitySeverityRank,
  type ReliabilitySignal,
} from '../Contracts/ReliabilitySignal.js';
import type {
  ReliabilityIncident,
  ReliabilityIncidentQuery,
  ReliabilitySignalAppendResult,
  ReliabilitySignalPersistencePort,
  ReliabilitySignalQuery,
} from './ReliabilitySignalPersistencePort.js';

const SIGNALS = 'shared_reliability_signals';
const INCIDENTS = 'shared_reliability_incidents';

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

  constructor(@InjectConnection() connection: Connection) {
    this.signals = connection.collection(SIGNALS);
    this.incidents = connection.collection(INCIDENTS);
  }

  async ensureIndexes(): Promise<void> {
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
      $inc: { occurrenceCount: 1 },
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
    return { duplicate: false, incidentKey: signal.incidentKey };
  }

  async listIncidents(query: ReliabilityIncidentQuery): Promise<ReliabilityIncident[]> {
    const limit = query.limit ?? 100;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError('RELIABILITY_INCIDENT_QUERY_LIMIT_INVALID');
    }
    const filter: Record<string, unknown> = {};
    if ('tenantId' in query.scope) {
      if (!query.scope.tenantId || query.scope.tenantId.length > 128) throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
      filter.tenantId = query.scope.tenantId;
    } else {
      filter.$or = [{ tenantId: { $exists: false } }, { tenantId: null }];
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
    if ('tenantId' in query.scope) {
      if (!query.scope.tenantId || query.scope.tenantId.length > 128) throw new TypeError('RELIABILITY_TENANT_SCOPE_INVALID');
      filter.tenantId = query.scope.tenantId;
    } else {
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
