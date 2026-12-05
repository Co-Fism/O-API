import { z } from 'zod';

const retentionScore = z.string().regex(/^(0|[1-9][0-9]{0,127})$/, 'Retention score must be a non-negative, arbitrary-precision decimal string (up to 128 digits).');
const policyIdentity = z.string().trim().min(1).max(100).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/);

export const EventRetentionPolicySchema = z.discriminatedUnion('mode', [
  z.object({
    policyId: policyIdentity,
    policyVersion: z.number().int().positive().max(2_147_483_647),
    mode: z.literal('TTL'),
    ttlSeconds: z.number().int().positive().max(100 * 365 * 24 * 60 * 60),
    retentionScore,
    legalHold: z.boolean().default(false),
  }).strict(),
  z.object({
    policyId: policyIdentity,
    policyVersion: z.number().int().positive().max(2_147_483_647),
    mode: z.literal('PERMANENT'),
    retentionScore,
    legalHold: z.boolean().default(false),
  }).strict(),
]);

export type EventRetentionPolicy = Readonly<z.infer<typeof EventRetentionPolicySchema>>;
export type EventRetentionSnapshot = Readonly<{
  policyId: string;
  policyVersion: number;
  mode: 'TTL' | 'PERMANENT';
  ttlSeconds: number | null;
  retentionScore: string;
  legalHold: boolean;
  expiresAt: Date | null;
}>;

/**
 * Resolve retention once, at event creation. Later policy edits never silently
 * shorten the lifetime of already persisted events.
 */
export function snapshotEventRetentionPolicy(
  input: unknown,
  occurredAt: Date,
): EventRetentionSnapshot {
  if (!Number.isFinite(occurredAt.getTime())) throw new TypeError('A valid event occurrence date is required.');
  const policy = EventRetentionPolicySchema.parse(input);
  const expiresAt = policy.mode === 'TTL'
    ? new Date(occurredAt.getTime() + policy.ttlSeconds * 1000)
    : null;
  return Object.freeze({
    policyId: policy.policyId,
    policyVersion: policy.policyVersion,
    mode: policy.mode,
    ttlSeconds: policy.mode === 'TTL' ? policy.ttlSeconds : null,
    retentionScore: policy.retentionScore,
    legalHold: policy.legalHold,
    expiresAt,
  });
}
