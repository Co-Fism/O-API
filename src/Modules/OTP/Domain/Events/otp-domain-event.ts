import { invariant } from '../Exceptions/otp-domain.error.js';

export interface OtpDomainEventInput<TPayload extends Readonly<Record<string, unknown>>> {
  readonly eventId: string;
  readonly operationId: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly eventType: string;
  readonly schemaVersion: number;
  readonly sequence: number;
  readonly occurredAt: number;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly compensatesEventId?: string;
  readonly payload: TPayload;
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) deepFreeze(child);
  Object.freeze(value);
}

/** Immutable domain fact. Infrastructure maps it to Shared/EventAudit envelope. */
export class OtpDomainEvent<TPayload extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>> {
  public readonly eventId: string;
  public readonly operationId: string;
  public readonly aggregateId: string;
  public readonly aggregateType: string;
  public readonly eventType: string;
  public readonly schemaVersion: number;
  public readonly sequence: number;
  public readonly occurredAt: number;
  public readonly correlationId: string;
  public readonly causationId?: string;
  public readonly compensatesEventId?: string;
  public readonly payload: TPayload;

  public constructor(input: OtpDomainEventInput<TPayload>) {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    invariant(uuid.test(input.eventId) && uuid.test(input.operationId), 'INVALID_ARGUMENT', 'Event and operation IDs must be UUIDs.');
    for (const [value, label] of [[input.aggregateId, 'Aggregate ID'], [input.aggregateType, 'Aggregate type'], [input.eventType, 'Event type'], [input.correlationId, 'Correlation ID']] as const) {
      invariant(value.trim().length > 0, 'INVALID_ARGUMENT', `${label} is required.`);
    }
    invariant(/^[A-Za-z][A-Za-z0-9_.-]*$/.test(input.eventType), 'INVALID_ARGUMENT', 'Event type format is invalid.');
    invariant(Number.isSafeInteger(input.schemaVersion) && input.schemaVersion > 0, 'INVALID_ARGUMENT', 'Event schema version must be positive.');
    invariant(Number.isSafeInteger(input.sequence) && input.sequence > 0, 'INVALID_ARGUMENT', 'Event sequence must be positive.');
    invariant(Number.isFinite(input.occurredAt) && input.occurredAt >= 0, 'INVALID_ARGUMENT', 'Event time is invalid.');
    if (input.causationId !== undefined) invariant(input.causationId.trim().length > 0, 'INVALID_ARGUMENT', 'Causation ID is invalid.');
    if (input.compensatesEventId !== undefined) {
      invariant(uuid.test(input.compensatesEventId), 'INVALID_ARGUMENT', 'Compensated event ID must be a UUID.');
      this.compensatesEventId = input.compensatesEventId;
    }

    this.eventId = input.eventId;
    this.operationId = input.operationId;
    this.aggregateId = input.aggregateId;
    this.aggregateType = input.aggregateType;
    this.eventType = input.eventType;
    this.schemaVersion = input.schemaVersion;
    this.sequence = input.sequence;
    this.occurredAt = input.occurredAt;
    this.correlationId = input.correlationId;
    if (input.causationId !== undefined) this.causationId = input.causationId;
    this.payload = { ...input.payload } as TPayload;
    deepFreeze(this.payload);
    Object.freeze(this);
  }
}
