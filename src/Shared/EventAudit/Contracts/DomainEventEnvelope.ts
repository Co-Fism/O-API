import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const identifier = z.string().trim().min(1).max(128);
const uuid = z.string().uuid();
const isoTimestamp = z.string().min(20).max(40).refine(
  value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value)),
  'A valid ISO-8601 timestamp with timezone is required.',
);

export const DomainEventEnvelopeSchema = z.object({
  eventId: uuid,
  operationId: uuid,
  correlationId: identifier,
  causationId: identifier.optional(),
  tenantId: identifier.optional(),
  module: z.string().trim().min(2).max(80).regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
  eventName: z.string().trim().min(2).max(160).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/),
  schemaVersion: z.number().int().positive().max(2_147_483_647),
  occurredAt: isoTimestamp,
  payload: z.record(z.string(), z.unknown()),
}).strict();

export type DomainEventEnvelope<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  Readonly<{
    eventId: string;
    operationId: string;
    correlationId: string;
    causationId?: string;
    tenantId?: string;
    module: string;
    eventName: string;
    schemaVersion: number;
    occurredAt: string;
    payload: Readonly<TPayload>;
  }>;

export type CreateDomainEventEnvelopeInput<TPayload extends Record<string, unknown>> = {
  module: string;
  eventName: string;
  schemaVersion: number;
  payload: TPayload;
  eventId?: string;
  operationId?: string;
  correlationId?: string;
  causationId?: string;
  tenantId?: string;
  occurredAt?: string | Date;
};

/**
 * Creates an immutable, versioned event envelope.
 *
 * IDs are generated at the event creation boundary, never by a transport
 * retry. Persist and reuse eventId when redelivering the same logical event.
 * attemptId deliberately does not belong here: each delivery attempt has
 * its own identity and is modelled separately.
 */
export function createDomainEventEnvelope<TPayload extends Record<string, unknown>>(
  input: CreateDomainEventEnvelopeInput<TPayload>,
): DomainEventEnvelope<TPayload> {
  const occurredAt = input.occurredAt instanceof Date
    ? input.occurredAt.toISOString()
    : input.occurredAt ?? new Date().toISOString();

  const candidate = {
    eventId: input.eventId ?? randomUUID(),
    operationId: input.operationId ?? randomUUID(),
    correlationId: input.correlationId ?? randomUUID(),
    ...(input.causationId ? { causationId: input.causationId } : {}),
    ...(input.tenantId ? { tenantId: input.tenantId } : {}),
    module: input.module,
    eventName: input.eventName,
    schemaVersion: input.schemaVersion,
    occurredAt,
    payload: input.payload,
  };

  return Object.freeze(DomainEventEnvelopeSchema.parse(candidate)) as DomainEventEnvelope<TPayload>;
}

/** Validates the transport-neutral envelope before it enters shared infrastructure. */
export function parseDomainEventEnvelope(value: unknown): DomainEventEnvelope {
  return DomainEventEnvelopeSchema.parse(value) as DomainEventEnvelope;
}
