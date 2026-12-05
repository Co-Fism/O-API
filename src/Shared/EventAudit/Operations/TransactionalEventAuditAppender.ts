import type { ClientSession } from 'mongoose';
import type { AuditRecord } from '../Contracts/AuditRecord.js';
import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { DomainEventSchemaRegistry } from '../Registry/DomainEventSchemaRegistry.js';
import type { AuditPersistencePort } from '../Persistence/AuditPersistencePort.js';
import type { OutboxPersistencePort } from '../Persistence/OutboxPersistencePort.js';
import { createAuditStreamId } from '../Persistence/MongoAppendOnlyAuditStore.js';

export interface TransactionalEventAuditAppendResult {
  eventId: string;
  auditId: string;
  streamId: string;
}

/**
 * Coordinates the shared domain-event outbox and append-only audit ledger.
 *
 * The caller owns the MongoDB transaction and must pass the same active
 * ClientSession used for its business mutation. This class never starts,
 * commits, retries, or publishes a transaction. If either append fails, the
 * caller must abort the enclosing transaction.
 */
export class TransactionalEventAuditAppender {
  constructor(
    private readonly registry: DomainEventSchemaRegistry,
    private readonly outbox: OutboxPersistencePort,
    private readonly audit: AuditPersistencePort,
  ) {}

  async append(
    eventInput: unknown,
    auditRecord: AuditRecord,
    session: ClientSession,
  ): Promise<TransactionalEventAuditAppendResult> {
    if (!session || !session.inTransaction()) {
      throw new Error('SHARED_EVENT_AUDIT_APPEND_REQUIRES_ACTIVE_TRANSACTION');
    }

    const event = this.registry.parse(eventInput) as DomainEventEnvelope;
    if (auditRecord.module !== event.module ||
        auditRecord.operationId !== event.operationId ||
        auditRecord.correlationId !== event.correlationId ||
        (auditRecord.tenantId ?? null) !== (event.tenantId ?? null)) {
      throw new Error('SHARED_EVENT_AUDIT_CONTEXT_MISMATCH');
    }

    const retention = this.registry.resolveRetentionPolicy(
      event.eventName,
      event.schemaVersion,
      new Date(event.occurredAt),
    );
    const streamId = createAuditStreamId(auditRecord);

    // Both ports receive the exact same session. No network publication occurs
    // here; the outbox dispatcher and checkpoint worker run after commit.
    await this.outbox.append(event, retention, session);
    await this.audit.append(auditRecord, streamId, session);

    return {
      eventId: event.eventId,
      auditId: auditRecord.auditId,
      streamId,
    };
  }
}
