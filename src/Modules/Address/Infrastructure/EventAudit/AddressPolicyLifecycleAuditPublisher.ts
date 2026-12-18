import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { z } from 'zod';
import { createAuditRecord } from '../../../../Shared/EventAudit/Contracts/AuditRecord.js';
import { createDomainEventEnvelope } from '../../../../Shared/EventAudit/Contracts/DomainEventEnvelope.js';
import { DomainEventSchemaRegistry } from '../../../../Shared/EventAudit/Registry/DomainEventSchemaRegistry.js';
import { TransactionalEventAuditAppender } from '../../../../Shared/EventAudit/Operations/TransactionalEventAuditAppender.js';
import { AddressCountryPolicyRegistry } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';
import type { AddressCountryPolicyRegistryEvent } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';

const POLICY_EVENT_NAME = 'Address.CountryPolicyLifecycleChanged';

const policyLifecyclePayloadSchema = z.object({
  changeType: z.enum(['POLICY_REGISTERED', 'DEFAULT_COUNTRY_CHANGED', 'POLICY_DISABLED']),
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  policyVersion: z.number().int().positive(),
  defaultCountryCode: z.string().regex(/^[A-Z]{2}$/),
}).strict();

export function registerAddressPolicyLifecycleEvent(
  registry: DomainEventSchemaRegistry,
): void {
  if (!registry.has(POLICY_EVENT_NAME, 1)) {
    registry.register(POLICY_EVENT_NAME, 1, policyLifecyclePayloadSchema, {
      retentionPolicy: {
        policyId: 'address-policy-lifecycle',
        policyVersion: 1,
        mode: 'PERMANENT',
        retentionScore: '100',
        legalHold: false,
      },
    });
  }
}

/**
 * Infrastructure observer for runtime country-policy changes.
 *
 * Registry mutation is awaited by this observer. A policy operation is not
 * reported successful unless the shared Outbox and append-only Audit record
 * commit together in one majority-acknowledged MongoDB transaction.
 */
@Injectable()
export class AddressPolicyLifecycleAuditPublisher implements OnModuleInit, OnModuleDestroy {
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly policies: AddressCountryPolicyRegistry,
    @InjectConnection() private readonly connection: Connection,
    @Optional() @Inject(TransactionalEventAuditAppender)
    private readonly appender?: TransactionalEventAuditAppender,
    @Optional() @Inject(DomainEventSchemaRegistry)
    private readonly eventSchemas?: DomainEventSchemaRegistry,
  ) {}

  onModuleInit(): void {
    if (this.appender && !this.eventSchemas) {
      throw new Error('ADDRESS_POLICY_LIFECYCLE_EVENT_SCHEMA_REGISTRY_UNAVAILABLE');
    }
    if (this.eventSchemas) registerAddressPolicyLifecycleEvent(this.eventSchemas);
    this.unsubscribe = this.policies.onPolicyEvent(event => this.append(event));
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private async append(event: AddressCountryPolicyRegistryEvent): Promise<void> {
    if (!this.appender) {
      throw new Error('ADDRESS_POLICY_LIFECYCLE_AUDIT_UNAVAILABLE');
    }

    const eventId = randomUUID();
    const operationId = randomUUID();
    const correlationId = `address-policy-${eventId}`;
    const envelope = createDomainEventEnvelope({
      module: 'Address',
      eventName: POLICY_EVENT_NAME,
      schemaVersion: 1,
      eventId,
      operationId,
      correlationId,
      occurredAt: event.occurredAt,
      payload: {
        changeType: event.type,
        countryCode: event.countryCode,
        policyVersion: event.policyVersion,
        defaultCountryCode: event.defaultCountryCode,
      },
    });
    const audit = createAuditRecord({
      operationId,
      correlationId,
      module: 'Address',
      action: POLICY_EVENT_NAME,
      evidenceType: 'COMMITTED',
      outcome: 'SUCCEEDED',
      occurredAt: event.occurredAt,
      details: {
        changeType: event.type,
        countryCode: event.countryCode,
        policyVersion: event.policyVersion,
        defaultCountryCode: event.defaultCountryCode,
        domainEventId: eventId,
      },
    });

    let session: Awaited<ReturnType<Connection['startSession']>>;
    try {
      session = await this.connection.startSession();
    } catch (error) {
      throw new Error('ADDRESS_POLICY_LIFECYCLE_AUDIT_SESSION_START_FAILED', { cause: error });
    }
    let committed = false;
    let operationError: unknown;
    try {
      await session.withTransaction(
        async () => {
          await this.appender!.append(envelope, audit, session);
        },
        {
          readPreference: 'primary',
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
      committed = true;
    } catch (error) {
      operationError = error;
      throw new Error('ADDRESS_POLICY_LIFECYCLE_AUDIT_APPEND_FAILED', { cause: error });
    } finally {
      try {
        await session.endSession();
      } catch (error) {
        if (!committed && operationError === undefined) {
          throw new Error('ADDRESS_POLICY_LIFECYCLE_AUDIT_SESSION_CLEANUP_FAILED', { cause: error });
        }
      }
    }
  }
}
