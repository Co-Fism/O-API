import { randomUUID } from 'node:crypto';

export type AddressEventJsonValue =
  | string
  | number
  | boolean
  | null
  | AddressEventJsonValue[]
  | { [key: string]: AddressEventJsonValue };

export const ADDRESS_DOMAIN_EVENT_NAMES = [
  'Address.Created',
  'Address.Updated',
  'Address.DefaultChanged',
  'Address.Deleted',
] as const;

export type AddressDomainEventName = typeof ADDRESS_DOMAIN_EVENT_NAMES[number];

export interface AddressDomainEvent {
  readonly eventId: string;
  readonly eventName: AddressDomainEventName;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly occurredAt: string;
  /** Deliberately metadata-only: no names, phones, postal codes or address text. */
  readonly payload: Readonly<Record<string, AddressEventJsonValue>>;
}

function freezeJson(value: AddressEventJsonValue): AddressEventJsonValue {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

export function createAddressDomainEvent(input: {
  eventName: AddressDomainEventName;
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: Date;
  payload?: Record<string, AddressEventJsonValue>;
}): AddressDomainEvent {
  if (!Number.isSafeInteger(input.aggregateVersion) || input.aggregateVersion < 1 ||
      !Number.isFinite(input.occurredAt.getTime())) {
    throw new TypeError('ADDRESS_DOMAIN_EVENT_METADATA_INVALID');
  }
  const payload = {
    aggregateId: input.aggregateId,
    aggregateVersion: input.aggregateVersion,
    ...(input.payload ?? {}),
  };
  freezeJson(payload);
  return Object.freeze({
    eventId: randomUUID(),
    eventName: input.eventName,
    aggregateId: input.aggregateId,
    aggregateVersion: input.aggregateVersion,
    occurredAt: input.occurredAt.toISOString(),
    payload,
  });
}
