import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const AuditRecordSchema = z.object({
  auditId: z.string().uuid(),
  operationId: z.string().uuid(),
  attemptId: z.string().uuid().optional(),
  correlationId: z.string().trim().min(1).max(128),
  causationId: z.string().trim().min(1).max(128).optional(),
  tenantId: z.string().trim().min(1).max(128).optional(),
  module: z.string().trim().min(2).max(80).regex(/^[A-Za-z][A-Za-z0-9_-]*$/),
  action: z.string().trim().min(2).max(160).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/),
  evidenceType: z.enum(['PRE_COMMIT_INTENT', 'COMMITTED', 'HTTP_OUTCOME', 'DELIVERY_ATTEMPT']),
  outcome: z.enum(['ATTEMPTED', 'SUCCEEDED', 'REJECTED', 'FAILED']),
  actorId: z.string().trim().min(1).max(128).optional(),
  occurredAt: z.string().datetime({ offset: true }),
  durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
  errorCode: z.string().trim().min(1).max(100).regex(/^[A-Z0-9_.-]+$/).optional(),
  details: z.record(z.string(), z.unknown()).default({}),
}).strict();

export type AuditRecord = Readonly<z.infer<typeof AuditRecordSchema>>;

export type CreateAuditRecordInput = Omit<z.input<typeof AuditRecordSchema>, 'auditId' | 'occurredAt'> & {
  auditId?: string;
  occurredAt?: Date | string;
};

/**
 * Creates a validated audit fact. This is a contract/factory only; durable
 * append-only storage, canonical signing and access policy are implemented
 * by the Audit Engine in a later phase.
 */
export function createAuditRecord(input: CreateAuditRecordInput): AuditRecord {
  const occurredAt = input.occurredAt instanceof Date
    ? input.occurredAt.toISOString()
    : input.occurredAt ?? new Date().toISOString();

  return Object.freeze(AuditRecordSchema.parse({
    ...input,
    auditId: input.auditId ?? randomUUID(),
    occurredAt,
  }));
}
