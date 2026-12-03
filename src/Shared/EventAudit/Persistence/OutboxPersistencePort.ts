import type { ClientSession } from 'mongoose';
import type { DomainEventEnvelope } from '../Contracts/DomainEventEnvelope.js';
import type { EventRetentionSnapshot } from '../Contracts/EventRetentionPolicy.js';

export type OutboxEventStatus = 'PENDING' | 'PROCESSING' | 'PUBLISHED' | 'FAILED';

export interface StoredOutboxEvent {
  eventId: string;
  operationId: string;
  correlationId: string;
  causationId?: string;
  tenantId?: string;
  module: string;
  eventName: string;
  schemaVersion: number;
  occurredAt: Date;
  payload: Record<string, unknown>;
  status: OutboxEventStatus;
  createdAt: Date;
  availableAt: Date;
  attemptCount: number;
  leaseGeneration: number;
  leaseToken: string | null;
  leaseUntil: Date | null;
  currentAttemptId?: string | null;
  publishedAt: Date | null;
  lastErrorCode: string | null;
  retention: EventRetentionSnapshot;
}

export interface OutboxClaim {
  event: StoredOutboxEvent;
  leaseToken: string;
  leaseGeneration: number;
  attemptId: string;
}

export interface OutboxClaimOptions {
  leaseMs: number;
  tenantId?: string;
  /** Maximum number of delivery attempts for this event. */
  maxAttempts?: number;
  /** Test-only clock override. Production claims use MongoDB server time. */
  now?: Date;
}

export interface OutboxPersistencePort {
  /** Must be called inside the same MongoDB transaction as the business mutation. */
  append(event: DomainEventEnvelope, retention: EventRetentionSnapshot, session: ClientSession): Promise<void>;
  claimNext(options: OutboxClaimOptions): Promise<OutboxClaim | null>;
  acknowledge(claim: OutboxClaim, publishedAt?: Date): Promise<boolean>;
  reschedule(claim: OutboxClaim, options: { availableAt: Date; errorCode: string }): Promise<boolean>;
  markFailed(claim: OutboxClaim, errorCode: string): Promise<boolean>;
  purgeExpiredPublished(options?: { now?: Date; limit?: number; tenantId?: string }): Promise<number>;
}
