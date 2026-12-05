import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { deepFreezeJson, JsonValueSchema } from './JsonValue.js';

const sensitiveKey = /password|secret|token|otp|api.?key|private.?key|access.?key|session.?key|authorization|cookie|credential|bearer|storage.?key|content.?hash|file.?name|original.?name|national.?id|phone|email|address/i;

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
  occurredAt: z.string().min(20).max(40).refine(
    value => Number.isFinite(Date.parse(value)) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value),
    'A valid timezone-aware ISO-8601 timestamp is required.',
  ),
  durationMs: z.number().int().nonnegative().max(86_400_000).optional(),
  errorCode: z.string().trim().min(1).max(100).regex(/^[A-Z0-9_.-]+$/).optional(),
  details: z.record(z.string().max(128), JsonValueSchema).default({}),
}).strict().superRefine((record, context) => {
  const inspect = (value: unknown, path: (string | number)[] = [], depth = 0): void => {
    if (depth > 8) {
      context.addIssue({ code: 'custom', path, message: 'Audit details exceed maximum nesting depth.' });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => inspect(item, [...path, index], depth + 1));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const childPath = [...path, key];
      if (sensitiveKey.test(key)) {
        context.addIssue({ code: 'custom', path: childPath, message: 'Sensitive audit detail keys are not permitted.' });
      }
      inspect(child, childPath, depth + 1);
    }
  };
  inspect(record.details, ['details']);
  if (record.evidenceType === 'PRE_COMMIT_INTENT' && record.outcome !== 'ATTEMPTED') {
    context.addIssue({ code: 'custom', path: ['outcome'], message: 'PRE_COMMIT_INTENT must have ATTEMPTED outcome.' });
  }
  if (record.evidenceType === 'COMMITTED' && record.outcome !== 'SUCCEEDED') {
    context.addIssue({ code: 'custom', path: ['outcome'], message: 'COMMITTED evidence must have SUCCEEDED outcome.' });
  }
  if (record.evidenceType === 'HTTP_OUTCOME' && !['SUCCEEDED', 'REJECTED', 'FAILED'].includes(record.outcome)) {
    context.addIssue({ code: 'custom', path: ['outcome'], message: 'HTTP_OUTCOME must describe a terminal request outcome.' });
  }
});

export type AuditRecord = Readonly<z.infer<typeof AuditRecordSchema>>;

export type CreateAuditRecordInput = Omit<z.input<typeof AuditRecordSchema>, 'auditId' | 'occurredAt'> & {
  auditId?: string;
  occurredAt?: Date | string;
};

/**
 * Creates a validated audit fact. This is a contract/factory only; durable
 * append-only storage, canonical signing and access policy are implemented
 * by the shared Audit Engine. Module-specific detail allowlists are still
 * required: a generic audit contract cannot infer the meaning of arbitrary text.
 */
export function createAuditRecord(input: CreateAuditRecordInput): AuditRecord {
  const occurredAt = input.occurredAt instanceof Date
    ? input.occurredAt.toISOString()
    : input.occurredAt ?? new Date().toISOString();

  const parsed = AuditRecordSchema.parse({
    ...input,
    auditId: input.auditId ?? randomUUID(),
    occurredAt,
  });
  deepFreezeJson(parsed.details);
  return Object.freeze(parsed);
}
