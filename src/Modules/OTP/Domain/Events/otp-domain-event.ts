import { invariant } from '../otp-domain.error.js';

export interface OtpDomainEventInput<TPayload extends Readonly<Record<string, unknown>>> {
  readonly eventId: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly eventType: string;
  readonly schemaVersion: number;
  readonly sequence: number;
  readonly occurredAt: number;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly payload: TPayload;
  /** Set only by a new compensating event; historical events are never deleted. */
  readonly compensatesEventId?: string;
}

/** Immutable append-only event. Reversal is represented by a compensating event. */
export class OtpDomainEvent<TPayload extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  public readonly eventId: string;
  public readonly aggregateId: string;
  public readonly aggregateType: string;
  public readonly eventType: string;
  public readonly schemaVersion: number;
  public readonly sequence: number;
  public readonly occurredAt: number;
  public readonly correlationId: string;
  public readonly causationId?: string;
  public readonly payload: TPayload;
  public readonly compensatesEventId?: string;

  public constructor(input: OtpDomainEventInput<TPayload>) {
    for (const [value, label] of [[input.eventId, 'Event ID'], [input.aggregateId, 'Aggregate ID'], [input.aggregateType, 'Aggregate type'], [input.eventType, 'Event type'], [input.correlationId, 'Correlation ID']] as const) {
      invariant(value.trim().length > 0, 'INVALID_ARGUMENT', `${label} is required.`);
    }
    invariant(Number.isInteger(input.schemaVersion) && input.schemaVersion > 0, 'INVALID_ARGUMENT', 'Event schema version must be positive.');
    invariant(Number.isInteger(input.sequence) && input.sequence > 0, 'INVALID_ARGUMENT', 'Event sequence must be positive.');
    invariant(Number.isFinite(input.occurredAt) && input.occurredAt >= 0, 'INVALID_ARGUMENT', 'Event time is invalid.');
    if (input.compensatesEventId !== undefined) invariant(input.compensatesEventId.trim().length > 0, 'INVALID_ARGUMENT', 'Compensated event ID is invalid.');
    this.eventId = input.eventId;
    this.aggregateId = input.aggregateId;
    this.aggregateType = input.aggregateType;
    this.eventType = input.eventType;
    this.schemaVersion = input.schemaVersion;
    this.sequence = input.sequence;
    this.occurredAt = input.occurredAt;
    this.correlationId = input.correlationId;
    if (input.causationId !== undefined) this.causationId = input.causationId;
    if (input.compensatesEventId !== undefined) this.compensatesEventId = input.compensatesEventId;
    this.payload = Object.freeze({ ...input.payload }) as TPayload;
    Object.freeze(this);
  }
}
