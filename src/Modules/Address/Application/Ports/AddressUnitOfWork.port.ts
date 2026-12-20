export interface AddressTransactionContext {
  /** Opaque identity for one transaction callback; it carries no adapter details. */
  readonly transactionId: string;
}

export interface AddressUnitOfWorkPort {
  execute<T>(work: (context: AddressTransactionContext) => Promise<T>): Promise<T>;
}
