import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { JsonValueSchema, deepFreezeJson, type JsonValue } from './JsonValue.js';

const sensitiveKey = /password|secret|token|otp|credential|authorization|cookie|private.?key|storage.?key|content.?hash|file.?name|original.?name|national.?id|phone|email|address|payload|body|stack|exception|message/i;

export const ReliabilitySignalSchema = z.object({
  signalId: z.string().uuid(),
  incidentKey: z.string().regex(/^[a-f0-9]{64}$/),
  category: z.enum([
    'DELIVERY', 'CONSUMER', 'AUDIT_INTEGRITY', 'SECURITY',
    'CAPACITY', 'RETENTION', 'WORKER', 'INFRASTRUCTURE',
  ]),
  severity: z.enum(['INFO', 'WARNING', 'ERROR', 'CRITICAL']),
  source: z.string().trim().min(2).max(128).regex(/^[A-Za-z][A-Za-z0-9._:-]*$/),
  errorCode: z.string().trim().min(1).max(100).regex(/^[A-Z0-9_.-]+$/),
  eventId: z.string().uuid().optional(),
  operationId: z.string().uuid().optional(),
  correlationId: z.string().trim().min(1).max(128).optional(),
  tenantId: z.string().trim().min(1).max(128).optional(),
  subjectId: z.string().trim().min(1).max(191).optional(),
  occurredAt: z.string().min(20).max(40).refine(
    value => Number.isFinite(Date.parse(value)) &&
      /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,9})?(?:Z|[+-]\\d{2}:\\d{2})$/.test(value),
    'A timezone-aware ISO-8601 timestamp is required.',
  ),
  details: z.record(z.string().max(128), JsonValueSchema).default({}),
}).strict().superRefine((signal, context) => {
  const inspect = (value: unknown, path: (string | number)[] = [], depth = 0): void => {
    if (depth > 6) {
      context.addIssue({ code: 'custom', path, message: 'Reliability details exceed maximum nesting depth.' });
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
        context.addIssue({ code: 'custom', path: childPath, message: 'Sensitive or unbounded diagnostic fields are forbidden.' });
      }
      inspect(child, childPath, depth + 1);
    }
  };
  inspect(signal.details, ['details']);
});

export type ReliabilitySignal = Readonly<z.infer<typeof ReliabilitySignalSchema>>;

export type CreateReliabilitySignalInput = Omit<
  z.input<typeof ReliabilitySignalSchema>,
  'signalId' | 'incidentKey' | 'occurredAt'
> & {
  signalId?: string;
  occurredAt?: Date | string;
};

const severityRank = { INFO: 10, WARNING: 20, ERROR: 30, CRITICAL: 40 } as const;

/**
 * Creates a privacy-bounded operational fact. Repeated signals for the same
 * source/code/subject share an incident key but retain distinct signal IDs.
 * Raw payloads, exception messages and stack traces are never valid details.
 */
export function createReliabilitySignal(input: CreateReliabilitySignalInput): ReliabilitySignal {
  const occurredAt = input.occurredAt instanceof Date
    ? input.occurredAt.toISOString()
    : input.occurredAt ?? new Date().toISOString();
  const subject = input.subjectId ?? input.eventId ?? input.operationId ??
    input.correlationId ?? input.tenantId ?? 'global';
  const incidentIdentity = [
    input.category, input.source, input.errorCode, input.tenantId ?? 'global', subject,
  ].join('\\u001f');
  const incidentKey = createHash('sha256').update(incidentIdentity, 'utf8').digest('hex');
  const candidate = {
    ...input,
    signalId: input.signalId ?? randomUUID(),
    incidentKey,
    occurredAt,
  };
  const result = ReliabilitySignalSchema.safeParse(candidate);
  if (!result.success) {
    throw new TypeError('RELIABILITY_SIGNAL_INVALID: ' + JSON.stringify(result.error.issues));
  }
  const parsed = result.data;
  deepFreezeJson(parsed.details as JsonValue);
  return Object.freeze(parsed);
}

export function reliabilitySeverityRank(severity: ReliabilitySignal['severity']): number {
  return severityRank[severity];
}
