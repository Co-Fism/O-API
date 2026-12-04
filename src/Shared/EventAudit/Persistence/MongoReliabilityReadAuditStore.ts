import { createHash, randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';
import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { ReliabilityReadScope } from './ReliabilitySignalPersistencePort.js';

export type ReliabilityReadResource = 'INCIDENTS' | 'SIGNALS' | 'ACTIONS';

export interface ReliabilityReadAuditInput {
  actorId: string;
  scope: ReliabilityReadScope;
  resource: ReliabilityReadResource;
  incidentKey?: string;
  resultCount: number;
  occurredAt?: Date;
}

export interface ReliabilityReadAuditRecord {
  readId: string;
  actorId: string;
  scopeType: 'TENANT' | 'GLOBAL';
  tenantId?: string;
  resource: ReliabilityReadResource;
  incidentKey?: string;
  resultCount: number;
  occurredAt: Date;
}

/** Append-only metadata-only audit of operational incident reads. */
@Injectable()
export class MongoReliabilityReadAuditStore {
  private readonly collection: ReturnType<Connection['collection']>;
  private readonly connection: Connection;

  constructor(@InjectConnection() connection: Connection) {
    this.connection = connection;
    this.collection = connection.collection('shared_reliability_read_audit');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ readId: 1 }, { unique: true, name: 'uniq_shared_reliability_read_id' });
    await this.collection.createIndex({ actorId: 1, occurredAt: -1, readId: 1 }, { name: 'shared_reliability_read_actor_history_idx' });
    await this.collection.createIndex({ tenantId: 1, occurredAt: -1, readId: 1 }, { name: 'shared_reliability_read_tenant_history_idx', sparse: true });
    await this.collection.createIndex({ resource: 1, occurredAt: -1 }, { name: 'shared_reliability_read_resource_history_idx' });
  }

  async append(input: ReliabilityReadAuditInput): Promise<ReliabilityReadAuditRecord> {
    const tenantScoped = input.scope && 'tenantId' in input.scope;
    const tenantId = tenantScoped ? input.scope.tenantId : undefined;
    const occurredAt = input.occurredAt ?? new Date();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(input.actorId) ||
        !input.scope ||
        (tenantScoped && (typeof tenantId !== 'string' || !tenantId || tenantId.length > 128)) ||
        (!tenantScoped && !('global' in input.scope && input.scope.global === true)) ||
        !['INCIDENTS', 'SIGNALS', 'ACTIONS'].includes(input.resource) ||
        (input.incidentKey !== undefined && !/^[a-f0-9]{64}$/.test(input.incidentKey)) ||
        !Number.isSafeInteger(input.resultCount) || input.resultCount < 0 || input.resultCount > 500 ||
        !(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime())) {
      throw new TypeError('RELIABILITY_READ_AUDIT_INPUT_INVALID');
    }
    const record: ReliabilityReadAuditRecord = {
      readId: randomUUID(),
      actorId: input.actorId,
      scopeType: tenantScoped ? 'TENANT' : 'GLOBAL',
      ...(tenantId ? { tenantId } : {}),
      resource: input.resource,
      ...(input.incidentKey ? { incidentKey: input.incidentKey } : {}),
      resultCount: input.resultCount,
      occurredAt,
    };
    const recordHash = createHash('sha256').update(JSON.stringify({
      ...record,
      occurredAt: occurredAt.toISOString(),
    })).digest('hex');
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.collection.insertOne({ ...record, recordHash } as never, { session });
      });
      return record;
    } finally {
      await session.endSession();
    }
  }
}
