import { randomUUID } from 'node:crypto';
import type {
  ReliabilityIncident,
  ReliabilityIncidentQuery,
  ReliabilityReadScope,
  ReliabilitySignalQuery,
  ReliabilityIncidentAction,
} from '../Persistence/ReliabilitySignalPersistencePort.js';
import type { ReliabilitySignal } from '../Contracts/ReliabilitySignal.js';
import type {
  MongoReliabilityReadAuditStore,
  ReliabilityReadResource,
} from '../Persistence/MongoReliabilityReadAuditStore.js';
import { MongoReliabilitySignalStore } from '../Persistence/MongoReliabilitySignalStore.js';

export interface ReliabilityIncidentReadAuthorizer {
  authorizeAndResolveActor(input: {
    principal: unknown;
    scope: ReliabilityReadScope;
    resource: ReliabilityReadResource;
    incidentKey?: string;
  }): Promise<{ actorId: string }>;
}

/**
 * Authenticated read boundary. Authorization is resolved by the host, and a
 * durable metadata-only access record is committed before results are returned.
 */
export class ReliabilityIncidentReadService {
  constructor(
    private readonly store: MongoReliabilitySignalStore,
    private readonly audit: MongoReliabilityReadAuditStore,
    private readonly authorizer: ReliabilityIncidentReadAuthorizer,
  ) {}

  async listIncidents(
    query: ReliabilityIncidentQuery,
    principal: unknown,
  ): Promise<ReliabilityIncident[]> {
    const actorId = await this.authorize(principal, query.scope, 'INCIDENTS');
    const results = await this.store.listIncidents(query);
    await this.audit.append({ actorId, scope: query.scope, resource: 'INCIDENTS', resultCount: results.length });
    return results;
  }

  async listSignals(
    query: ReliabilitySignalQuery,
    principal: unknown,
  ): Promise<ReliabilitySignal[]> {
    const actorId = await this.authorize(principal, query.scope, 'SIGNALS', query.incidentKey);
    const results = await this.store.listSignals(query);
    await this.audit.append({
      actorId, scope: query.scope, resource: 'SIGNALS',
      incidentKey: query.incidentKey, resultCount: results.length,
    });
    return results;
  }

  async listActions(
    query: ReliabilitySignalQuery,
    principal: unknown,
  ): Promise<ReliabilityIncidentAction[]> {
    const actorId = await this.authorize(principal, query.scope, 'ACTIONS', query.incidentKey);
    const results = await this.store.listIncidentActions(query);
    await this.audit.append({
      actorId, scope: query.scope, resource: 'ACTIONS',
      incidentKey: query.incidentKey, resultCount: results.length,
    });
    return results;
  }

  private async authorize(
    principal: unknown,
    scope: ReliabilityReadScope,
    resource: ReliabilityReadResource,
    incidentKey?: string,
  ): Promise<string> {
    if (!scope) throw new TypeError('RELIABILITY_READ_SCOPE_REQUIRED');
    const authorization = await this.authorizer.authorizeAndResolveActor({
      principal, scope, resource, ...(incidentKey ? { incidentKey } : {}),
    });
    if (!authorization || !/^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/.test(authorization.actorId)) {
      throw new Error('RELIABILITY_READ_ACTOR_NOT_AUTHENTICATED');
    }
    return authorization.actorId;
  }
}
