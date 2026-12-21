import { z } from 'zod';
import { createAuditRecord } from '../../../../Shared/EventAudit/Contracts/AuditRecord.js';
import { createDomainEventEnvelope } from '../../../../Shared/EventAudit/Contracts/DomainEventEnvelope.js';
import type { EventRetentionPolicy } from '../../../../Shared/EventAudit/Contracts/EventRetentionPolicy.js';
import { DomainEventSchemaRegistry } from '../../../../Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../../../../Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';
import type { AddressDomainEvent } from '../../Domain/Events/AddressDomainEvent.js';
import type { AddressAuditContext, AddressEventAuditPort } from '../../Application/Ports/AddressEventAudit.port.js';
import type { AddressTransactionContext } from '../../Application/Ports/AddressUnitOfWork.port.js';
import { resolveMongoAddressTransactionContext } from '../Transactions/MongoAddressTransactionContext.js';

const legacyMetadataPayload = z.object({
  aggregateId: z.string().uuid(),
  aggregateVersion: z.number().int().positive(),
}).strict();

const legacyUpdatedPayload = legacyMetadataPayload.extend({
  changedFields: z.array(z.enum(['label', 'location', 'details', 'postalCode', 'buyer', 'recipient'])).min(1).max(6),
}).strict();

const legacyDefaultPayload = legacyMetadataPayload.extend({ isDefault: z.boolean() }).strict();

const metadataPayload = z.object({
  aggregateId: z.string().regex(/^[0-9a-f]{24}$/),
  aggregateVersion: z.number().int().positive(),
}).strict();

const updatedPayload = metadataPayload.extend({
  changedFields: z.array(z.enum(['label', 'location', 'details', 'postalCode', 'buyer', 'recipient'])).min(1).max(6),
}).strict();

const defaultPayload = metadataPayload.extend({ isDefault: z.boolean() }).strict();

/** Register both the historical UUID event contract and the canonical AddressId contract. */
export function registerAddressDomainEvents(
  registry: DomainEventSchemaRegistry,
  retentionPolicy: EventRetentionPolicy,
): void {
  const versions = [
    {
      version: 1,
      definitions: [
        ['Address.Created', legacyDefaultPayload],
        ['Address.Updated', legacyUpdatedPayload],
        ['Address.DefaultChanged', legacyDefaultPayload],
        ['Address.Deleted', legacyMetadataPayload],
      ],
    },
    {
      version: 2,
      definitions: [
        ['Address.Created', defaultPayload],
        ['Address.Updated', updatedPayload],
        ['Address.DefaultChanged', defaultPayload],
        ['Address.Deleted', metadataPayload],
      ],
    },
  ] as const;
  for (const { version, definitions } of versions) {
    for (const [eventName, schema] of definitions) {
      if (!registry.has(eventName, version)) registry.register(eventName, version, schema, { retentionPolicy });
    }
  }
}

/**
 * Adapter to the shared transactional EventAudit engine. It intentionally sends
 * only aggregate metadata; buyer/recipient names, phone numbers, postal codes,
 * and address text never enter audit details or event payloads.
 */
export class AddressEventAuditAdapter implements AddressEventAuditPort {
  constructor(private readonly appender: TransactionalEventAuditAppender) {}

  async append(
    events: readonly AddressDomainEvent[],
    context: AddressAuditContext,
    transaction: AddressTransactionContext,
  ): Promise<readonly { eventId: string; auditId: string; streamId: string }[]> {
    const session = resolveMongoAddressTransactionContext(transaction);
    if (!session || !session.inTransaction()) {
      throw new Error('ADDRESS_EVENT_AUDIT_REQUIRES_ACTIVE_TRANSACTION');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(context.operationId) ||
        typeof context.correlationId !== 'string' || !context.correlationId.trim() || context.correlationId.length > 128) {
      throw new TypeError('ADDRESS_AUDIT_CONTEXT_INVALID');
    }
    const results: { eventId: string; auditId: string; streamId: string }[] = [];
    for (const event of events) {
      if (!event || event.payload.aggregateId !== event.aggregateId ||
          event.payload.aggregateVersion !== event.aggregateVersion) {
        throw new TypeError('ADDRESS_DOMAIN_EVENT_IDENTITY_MISMATCH');
      }
      const envelope = createDomainEventEnvelope({
        module: 'Address',
        eventName: event.eventName,
        schemaVersion: 2,
        eventId: event.eventId,
        operationId: context.operationId,
        correlationId: context.correlationId,
        occurredAt: event.occurredAt,
        payload: { ...event.payload },
      });
      const audit = createAuditRecord({
        operationId: context.operationId,
        correlationId: context.correlationId,
        module: 'Address',
        action: event.eventName,
        evidenceType: 'COMMITTED',
        outcome: 'SUCCEEDED',
        ...(context.actorId ? { actorId: context.actorId } : {}),
        occurredAt: event.occurredAt,
        details: {
          aggregateId: event.aggregateId,
          aggregateVersion: event.aggregateVersion,
          domainEventId: event.eventId,
        },
      });
      results.push(await this.appender.append(envelope, audit, session));
    }
    return results;
  }
}
