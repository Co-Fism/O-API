import { invariant } from '../Exceptions/otp-domain.error.js';
import { OtpDomainEvent } from '../Events/otp-domain-event.js';
import { OtpEntity } from './otp-entity.js';
import type { OtpStringValueObject } from '../ValueObjects/otp-value-object.js';

/**
 * Aggregate root event buffer. Events remain pending until the repository has
 * atomically committed state and event stream, then markCommitted is called.
 */
export abstract class OtpAggregateRoot<TId extends OtpStringValueObject> extends OtpEntity<TId> {
  private versionValue = 0;
  private readonly pendingEvents: OtpDomainEvent[] = [];

  protected recordDomainEvent(event: OtpDomainEvent): void {
    invariant(event.aggregateId === this.identity.toString(), 'BINDING_MISMATCH', 'Event belongs to another aggregate.');
    invariant(event.sequence === this.versionValue + this.pendingEvents.length + 1, 'EVENT_SEQUENCE_CONFLICT', 'Event sequence is not contiguous.');
    this.pendingEvents.push(event);
  }

  public get aggregateVersion(): number { return this.versionValue; }
  public get uncommittedEvents(): readonly OtpDomainEvent[] { return [...this.pendingEvents]; }

  /** Call only after aggregate state and events have committed atomically. */
  public markCommitted(committedVersion: number): void {
    const expected = this.versionValue + this.pendingEvents.length;
    invariant(Number.isInteger(committedVersion) && committedVersion === expected, 'CONCURRENCY_CONFLICT', 'Committed aggregate version does not match pending event count.');
    this.pendingEvents.length = 0;
    this.versionValue = committedVersion;
  }
}
