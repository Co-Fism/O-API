import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const timestamp = z.string().refine(
  value => Number.isFinite(Date.parse(value)) && /(?:Z|[+-]\d{2}:\d{2})$/.test(value),
  'A timezone-aware timestamp is required.',
);

export const OperationAttemptSchema = z.object({
  attemptId: z.string().uuid(),
  operationId: z.string().uuid(),
  eventId: z.string().uuid().optional(),
  attemptNumber: z.number().int().positive(),
  kind: z.enum(['AUTOMATIC', 'MANUAL_REPLAY', 'RECOVERY']),
  outcome: z.enum(['STARTED', 'SUCCEEDED', 'FAILED', 'ABANDONED']),
  actorId: z.string().trim().min(1).max(128).optional(),
  startedAt: timestamp,
  completedAt: timestamp.optional(),
  errorCode: z.string().trim().min(1).max(100).regex(/^[A-Z0-9_.-]+$/).optional(),
}).strict().superRefine((attempt, context) => {
  const isTerminal = attempt.outcome !== 'STARTED';
  if (isTerminal && !attempt.completedAt) {
    context.addIssue({
      code: 'custom',
      path: ['completedAt'],
      message: 'A completedAt timestamp is required for a terminal attempt.',
    });
  }
  if (!isTerminal && attempt.completedAt) {
    context.addIssue({
      code: 'custom',
      path: ['completedAt'],
      message: 'A STARTED attempt cannot have completedAt.',
    });
  }
  if (attempt.outcome === 'FAILED' && !attempt.errorCode) {
    context.addIssue({
      code: 'custom',
      path: ['errorCode'],
      message: 'A normalized errorCode is required for failed attempts.',
    });
  }
});

export type OperationAttempt = Readonly<z.infer<typeof OperationAttemptSchema>>;

export type CreateOperationAttemptInput = {
  operationId: string;
  eventId?: string;
  attemptNumber: number;
  kind: OperationAttempt['kind'];
  actorId?: string;
  outcome?: OperationAttempt['outcome'];
  startedAt?: Date;
};

export function createOperationAttempt(input: CreateOperationAttemptInput): OperationAttempt {
  const candidate = {
    attemptId: randomUUID(),
    operationId: input.operationId,
    ...(input.eventId ? { eventId: input.eventId } : {}),
    attemptNumber: input.attemptNumber,
    kind: input.kind,
    outcome: input.outcome ?? 'STARTED',
    ...(input.actorId ? { actorId: input.actorId } : {}),
    startedAt: (input.startedAt ?? new Date()).toISOString(),
  };
  return Object.freeze(OperationAttemptSchema.parse(candidate));
}
