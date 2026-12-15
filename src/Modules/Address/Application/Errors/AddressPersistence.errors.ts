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
