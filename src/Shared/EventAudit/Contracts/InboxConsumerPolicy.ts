import { z } from 'zod';

export const InboxConsumerPolicySchema = z.object({
  policyId: z.string().trim().min(3).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  policyVersion: z.number().int().positive().max(2_147_483_647),
  retention: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('PERMANENT') }).strict(),
    z.object({
      mode: z.literal('TTL'),
      ttlSeconds: z.number().int().min(60).max(10 * 365 * 24 * 60 * 60),
      maxRedeliveryWindowSeconds: z.number().int().min(0).max(10 * 365 * 24 * 60 * 60),
    }).strict().refine(
      value => value.ttlSeconds >= value.maxRedeliveryWindowSeconds + 60,
      'Inbox TTL must exceed the maximum automatic redelivery/manual replay window.',
    ),
  ]),
  requireTenantId: z.boolean(),
  maxEnvelopeBytes: z.number().int().min(256).max(256 * 1024),
  admissionWindowSeconds: z.number().int().min(10).max(3600),
  maxEventsPerWindow: z.number().int().min(1).max(1_000_000),
  maxEventsPerTenantWindow: z.number().int().min(1).max(1_000_000),
  maxStoredReceipts: z.number().int().min(1).max(100_000_000),
  maxStoredReceiptsPerTenant: z.number().int().min(1).max(100_000_000),
}).strict().refine(
  value => value.maxEventsPerTenantWindow <= value.maxEventsPerWindow &&
    value.maxStoredReceiptsPerTenant <= value.maxStoredReceipts,
  'Per-tenant admission limit cannot exceed the consumer-wide limit.',
);

export type InboxConsumerPolicy = z.infer<typeof InboxConsumerPolicySchema>;

/**
 * Safe compatibility policy for consumers that have not registered a
 * domain-specific schedule yet: receipts are permanent, payloads are not
 * retained, and both consumer-wide and tenant-scoped ingress are bounded.
 */
export const LEGACY_PERMANENT_INBOX_POLICY: InboxConsumerPolicy = Object.freeze({
  policyId: 'legacy-permanent',
  policyVersion: 1,
  retention: Object.freeze({ mode: 'PERMANENT' as const }),
  requireTenantId: false,
  maxEnvelopeBytes: 64 * 1024,
  admissionWindowSeconds: 60,
  maxEventsPerWindow: 10_000,
  maxEventsPerTenantWindow: 1_000,
  maxStoredReceipts: 1_000_000,
  maxStoredReceiptsPerTenant: 100_000,
});
