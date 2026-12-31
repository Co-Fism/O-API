import { invariant } from '../Exceptions/otp-domain.error.js';
import { OtpDomainEvent } from '../Events/otp-domain-event.js';
import type { OtpEventMetadata } from '../otp-domain.types.js';
import { OtpStringValueObject } from '../ValueObjects/otp-value-object.js';

export abstract class OtpEntity<TId extends OtpStringValueObject> {
  protected constructor(public readonly identity: TId) {
    invariant(identity.toString().length > 0, 'INVALID_ARGUMENT', 'Entity identity is required.');
  }

  public equals(other: OtpEntity<OtpStringValueObject>): boolean {
    return this.constructor === other.constructor && this.identity.equals(other.identity);
  }
}

/** Aggregate event buffer; clear only after the shared outbox transaction commits. */
export abstract class OtpAggregateRoot<TId extends OtpStringValueObject> extends OtpEntity<TId> {
  private versionValue = 0;
  private readonly pendingEvents: OtpDomainEvent[] = [];
  private readonly pendingEventIds = new Set<string>();

  protected recordEvent(
    eventType: string,
    occurredAt: number,
    metadata: OtpEventMetadata,
    payload: Readonly<Record<string, unknown>>,
  ): void {
    invariant(!this.pendingEventIds.has(metadata.eventId), 'EVENT_ID_CONFLICT', 'Event ID is already pending.');
    const sequence = this.versionValue + this.pendingEvents.length + 1;
    const event = new OtpDomainEvent({
      eventId: metadata.eventId,
      operationId: metadata.operationId,
      aggregateId: this.identity.toString(),
      aggregateType: this.constructor.name,
      eventType,
      schemaVersion: 1,
      sequence,
      occurredAt,
      correlationId: metadata.correlationId,
      ...(metadata.causationId === undefined ? {} : { causationId: metadata.causationId }),
      payload: { aggregateVersion: sequence, ...payload },
    });
    this.pendingEvents.push(event);
    this.pendingEventIds.add(event.eventId);
  }

  public get aggregateVersion(): number { return this.versionValue + this.pendingEvents.length; }
  public get uncommittedEvents(): readonly OtpDomainEvent[] { return [...this.pendingEvents]; }

  /** Must be called only after state and shared event/audit append commit atomically. */
  public markCommitted(committedVersion: number): void {
    const expected = this.versionValue + this.pendingEvents.length;
    invariant(Number.isInteger(committedVersion) && committedVersion === expected, 'CONCURRENCY_CONFLICT', 'Committed aggregate version mismatch.');
    this.pendingEvents.length = 0;
    this.pendingEventIds.clear();
    this.versionValue = committedVersion;
  }
}
