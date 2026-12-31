export interface OtpAggregateSnapshot<TState> {
  readonly aggregateId: string;
  readonly version: number;
  readonly state: TState;
}

/**
 * Aggregate state persistence only. Domain events are appended by the shared
 * EventAudit adapter in the same application-owned transaction, not by a
 * parallel OTP event store.
 */
export interface OtpAggregateRepository<TState, TTransaction = unknown> {
  load(aggregateId: string, transaction?: TTransaction): Promise<OtpAggregateSnapshot<TState> | null>;
  save(input: {
    readonly aggregateId: string;
    readonly expectedVersion: number;
    readonly nextVersion: number;
    readonly state: TState;
    readonly transaction: TTransaction;
  }): Promise<void>;
}
