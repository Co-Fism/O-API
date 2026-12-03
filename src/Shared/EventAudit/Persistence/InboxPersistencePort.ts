import type { ClientSession } from 'mongoose';
import type { InboxConsumerPolicy } from '../Contracts/InboxConsumerPolicy.js';

export interface InboxEventEnvelope {
  eventId: string;
  eventName: string;
  schemaVersion: number;
  correlationId?: string | null;
  operationId?: string;
  tenantId?: string;
  module?: string;
  causationId?: string;
  occurredAt?: string;
  payload?: Record<string, unknown>;
}

export type InboxConsumeResult = 'PROCESSED' | 'DUPLICATE';

export interface InboxPersistencePort {
  ensureIndexes(): Promise<void>;
  consume(
    consumerName: string,
    event: InboxEventEnvelope,
    policy: InboxConsumerPolicy,
    applyLocalEffects: (session: ClientSession) => Promise<void>,
  ): Promise<InboxConsumeResult>;
  purgeExpiredProcessed(options?: { now?: Date; limit?: number; consumerName?: string }): Promise<number>;
}
