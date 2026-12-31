import { invariant } from '../Exceptions/OtpDomainError.js';
import { OtpDomainEvent } from '../Events/OtpDomainEvent.js';
import type { OtpEventMetadata } from '../OtpDomainTypes.js';
import { OtpStringValueObject } from '../ValueObjects/OtpValueObject.js';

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

  protected assertCanRecordEvent(metadata: OtpEventMetadata, occurredAt: number): void {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    invariant(uuid.test(metadata.eventId) && uuid.test(metadata.operationId), 'INVALID_ARGUMENT', 'Event and operation IDs must be UUIDs.');
    invariant(metadata.occurredAt === occurredAt && Number.isSafeInteger(occurredAt) && occurredAt >= 0, 'INVALID_ARGUMENT', 'Event occurrence time must match the domain transition time.');
    invariant(metadata.correlationId.trim().length > 0 && metadata.correlationId.length <= 128, 'INVALID_ARGUMENT', 'Event correlation ID is invalid.');
    if (metadata.causationId !== undefined) {
      invariant(metadata.causationId.trim().length > 0 && metadata.causationId.length <= 128, 'INVALID_ARGUMENT', 'Event causation ID is invalid.');
    }
    if (metadata.compensatesEventId !== undefined) invariant(uuid.test(metadata.compensatesEventId), 'INVALID_ARGUMENT', 'Compensated event ID must be a UUID.');
    invariant(!this.pendingEventIds.has(metadata.eventId), 'EVENT_ID_CONFLICT', 'Event ID is already pending.');
  }

  protected recordEvent(
    eventType: string,
    occurredAt: number,
    metadata: OtpEventMetadata,
    payload: Readonly<Record<string, unknown>>,
  ): void {
    this.assertCanRecordEvent(metadata, occurredAt);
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
      ...(metadata.compensatesEventId === undefined ? {} : { compensatesEventId: metadata.compensatesEventId }),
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
    invariant(Number.isSafeInteger(committedVersion) && committedVersion === expected, 'CONCURRENCY_CONFLICT', 'Committed aggregate version mismatch.');
    this.pendingEvents.length = 0;
    this.pendingEventIds.clear();
    this.versionValue = committedVersion;
  }
}
