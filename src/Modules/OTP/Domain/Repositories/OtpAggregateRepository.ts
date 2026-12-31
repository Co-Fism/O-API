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

export interface OtpTransactionIdempotencyScope {
  readonly consumerId: string;
  readonly purpose: string;
  readonly flowId: string;
  readonly idempotencyKey: string;
}

export interface OtpIdempotentAggregate<TState> {
  readonly snapshot: OtpAggregateSnapshot<TState>;
  /** Opaque, application-computed fingerprint of the normalized issue request. */
  readonly requestFingerprint: string;
}

/**
 * Transaction aggregate persistence contract.
 *
 * Implementations MUST enforce a unique compound key over the idempotency
 * scope, compare requestFingerprint on conflict, and perform lookup/create in
 * the caller's transaction. Same key + same fingerprint returns the existing
 * aggregate; same key + different fingerprint is an idempotency conflict.
 * Mongo implementations should back this with a unique compound index rather
 * than process-local maps or read-then-write checks.
 */
export interface OtpTransactionRepository<TState, TTransaction = unknown>
  extends OtpAggregateRepository<TState, TTransaction> {
  findByIdempotencyKey(
    scope: OtpTransactionIdempotencyScope,
    transaction: TTransaction,
  ): Promise<OtpIdempotentAggregate<TState> | null>;

  createIdempotent(input: {
    readonly scope: OtpTransactionIdempotencyScope;
    readonly requestFingerprint: string;
    readonly aggregateId: string;
    readonly state: TState;
    readonly transaction: TTransaction;
  }): Promise<
    | { readonly outcome: 'CREATED'; readonly snapshot: OtpAggregateSnapshot<TState> }
    | { readonly outcome: 'EXISTING'; readonly aggregate: OtpIdempotentAggregate<TState> }
  >;
}
