import type { ClientSession } from 'mongoose';
import { z } from 'zod';
import { createAuditRecord } from '../../../../Shared/EventAudit/Contracts/AuditRecord.js';
import { createDomainEventEnvelope } from '../../../../Shared/EventAudit/Contracts/DomainEventEnvelope.js';
import type { EventRetentionPolicy } from '../../../../Shared/EventAudit/Contracts/EventRetentionPolicy.js';
import { DomainEventSchemaRegistry } from '../../../../Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../../../../Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';
import type { JsonValue } from '../../../../Shared/EventAudit/Contracts/JsonValue.js';
import type { OtpDomainEvent } from '../../Domain/Events/OtpDomainEvent.js';

const OTP_EVENT_NAMES = [
  'Otp.TransactionIssued',
  'Otp.TransactionDeliveryFailed',
  'Otp.TransactionVerificationRejected',
  'Otp.TransactionLocked',
  'Otp.TransactionVerified',
  'Otp.TransactionConsumed',
  'Otp.TransactionExpired',
  'Otp.TransactionCancelled',
  'Otp.VerificationReceiptIssued',
  'Otp.VerificationReceiptConsumed',
  'Otp.VerificationReceiptRevoked',
  'Otp.VerificationReceiptExpired',
] as const;

const otpEventPayloadSchema = z.object({
  aggregateVersion: z.number().int().positive(),
  transactionId: z.string().trim().min(1).max(128),
  consumerId: z.string().trim().min(1).max(128),
  purpose: z.string().trim().min(1).max(128),
  flowId: z.string().trim().min(1).max(128),
  status: z.string().trim().min(1).max(40),
  attempts: z.number().int().nonnegative(),
  policyVersion: z.string().trim().min(1).max(128),
  compensatesEventId: z.string().uuid().optional(),
}).strict();

/** Registers OTP event versions with the existing shared event schema registry. */
export function registerOtpDomainEvents(
  registry: DomainEventSchemaRegistry,
  retentionPolicy: EventRetentionPolicy,
): void {
  for (const eventName of OTP_EVENT_NAMES) {
    if (!registry.has(eventName, 1)) {
      registry.register(eventName, 1, otpEventPayloadSchema, { retentionPolicy });
    }
  }
}

/**
 * Converts domain facts to the canonical shared envelope and appends Outbox +
 * committed Audit evidence in the caller's Mongo transaction. It never publishes
 * to Redis; the shared dispatcher owns post-commit delivery and retries.
 */
export class OtpEventAuditAdapter {
  public constructor(private readonly appender: TransactionalEventAuditAppender) {}

  public async append(events: readonly OtpDomainEvent[], session: ClientSession): Promise<void> {
    if (!session?.inTransaction()) {
      throw new Error('OTP_EVENT_AUDIT_REQUIRES_ACTIVE_TRANSACTION');
    }

    for (const event of events) {
      const eventName = event.eventType;
      if (!(OTP_EVENT_NAMES as readonly string[]).includes(eventName)) {
        throw new TypeError('OTP_DOMAIN_EVENT_NOT_REGISTERED');
      }
      const payload = otpEventPayloadSchema.parse({
        ...event.payload,
        ...(event.compensatesEventId === undefined ? {} : { compensatesEventId: event.compensatesEventId }),
      }) as Record<string, JsonValue>;
      const occurredAt = new Date(event.occurredAt);
      const causationId = event.causationId ?? event.compensatesEventId;
      const envelope = createDomainEventEnvelope({
        module: 'OTP',
        eventName,
        schemaVersion: event.schemaVersion,
        eventId: event.eventId,
        operationId: event.operationId,
        correlationId: event.correlationId,
        ...(causationId === undefined ? {} : { causationId }),
        occurredAt,
        payload,
      });
      const audit = createAuditRecord({
        auditId: event.eventId,
        operationId: event.operationId,
        correlationId: event.correlationId,
        module: 'OTP',
        action: eventName,
        evidenceType: 'COMMITTED',
        outcome: 'SUCCEEDED',
        occurredAt,
        details: {
          aggregateId: event.aggregateId,
          aggregateVersion: event.sequence,
          domainEventId: event.eventId,
        },
      });
      await this.appender.append(envelope, audit, session);
    }
  }
}
