import { randomUUID } from 'node:crypto';

export type AddressEventJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly AddressEventJsonValue[]
  | { readonly [key: string]: AddressEventJsonValue };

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
  const payload = Object.freeze({
    aggregateId: input.aggregateId,
    aggregateVersion: input.aggregateVersion,
    ...(input.payload ?? {}),
  });
  return Object.freeze({
    eventId: randomUUID(),
    eventName: input.eventName,
    aggregateId: input.aggregateId,
    aggregateVersion: input.aggregateVersion,
    occurredAt: input.occurredAt.toISOString(),
    payload,
  });
}
