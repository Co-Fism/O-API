import type { OtpDomainEvent } from '../Events/otp-domain-event.js';

export interface OtpAggregateSnapshot<TState> {
  readonly aggregateId: string;
  readonly version: number;
  readonly state: TState;
}

/**
 * Persistence port. Implementations must atomically compare expectedVersion,
 * persist the new snapshot and append its events in one transaction/CAS.
 */
export interface OtpAggregateRepository<TState> {
  load(aggregateId: string): Promise<OtpAggregateSnapshot<TState> | null>;
  save(input: {
    readonly aggregateId: string;
    readonly expectedVersion: number;
    readonly nextVersion: number;
    readonly state: TState;
    readonly events: readonly OtpDomainEvent[];
  }): Promise<void>;
}

/** Append-only event stream port; duplicate event IDs must be idempotent. */
export interface OtpEventStore {
  append(aggregateId: string, expectedSequence: number, events: readonly OtpDomainEvent[]): Promise<number>;
  read(aggregateId: string, afterSequence?: number, limit?: number): Promise<readonly OtpDomainEvent[]>;
  findByEventId(eventId: string): Promise<OtpDomainEvent | null>;
}
