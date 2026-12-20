export class AddressAggregateConcurrencyError extends Error {
  constructor(readonly aggregateId: string) {
    super('ADDRESS_AGGREGATE_CONCURRENCY_CONFLICT');
    this.name = 'AddressAggregateConcurrencyError';
  }
}

export class AddressDefaultConflictError extends Error {
  constructor(readonly ownerUserId: string) {
    super('ADDRESS_DEFAULT_ADDRESS_CONFLICT');
    this.name = 'AddressDefaultConflictError';
  }
}

export class AddressCreationRequestConflictError extends Error {
  constructor(readonly ownerUserId: string, readonly idempotencyKey: string) {
    super('ADDRESS_CREATE_REQUEST_ALREADY_COMMITTED');
    this.name = 'AddressCreationRequestConflictError';
  }
}

export class AddressPersistenceUnavailableError extends Error {
  constructor() {
    super('ADDRESS_PERSISTENCE_UNAVAILABLE');
    this.name = 'AddressPersistenceUnavailableError';
  }
}
