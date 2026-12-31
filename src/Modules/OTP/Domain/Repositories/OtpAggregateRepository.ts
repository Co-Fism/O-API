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
  /**
   * Opaque, application-computed fingerprint of normalized caller intent.
   * Exclude generated transaction IDs, OTP/code digests, event IDs and timestamps.
   * Include consumer, purpose, flow, target binding, channel, assurance,
   * assertion kind and requested policy-relevant parameters.
   */
  readonly requestFingerprint: string;
}

/**
 * Transaction aggregate persistence contract.
 *
 * Implementations MUST enforce a unique compound key over the idempotency
 * scope, compare requestFingerprint on conflict, and perform lookup/create in
 * the caller's transaction. Same key + same fingerprint returns the existing
 * aggregate; same key + different fingerprint MUST throw IDEMPOTENCY_CONFLICT
 * and must never return an existing aggregate as a successful replay.
 * Flow admission (active-count and cooldown) must also be reserved atomically
 * with creation; the supplied limits are not permission to rely on a stale
 * process-local snapshot. Idempotency lookup must precede admission checks so
 * a valid retry is not rejected by current capacity/cooldown limits. Mongo implementations should use transactional
 * conditional updates/unique indexes rather than read-then-write checks.
 */
export interface OtpTransactionRepository<TState, TTransaction = unknown>
  extends OtpAggregateRepository<TState, TTransaction> {
  findByIdempotencyKey(
    scope: OtpTransactionIdempotencyScope,
    transaction: TTransaction,
  ): Promise<OtpIdempotentAggregate<TState> | null>;

  createIdempotent(input: {
    readonly scope: OtpTransactionIdempotencyScope;
    /** Fingerprint of caller intent, not generated OTP/code or event material. */
    readonly requestFingerprint: string;
    readonly aggregateId: string;
    readonly state: TState;
    readonly flowAdmission: {
      readonly now: number;
      readonly maxConcurrentTransactions: number;
      readonly resendCooldownMs: number;
    };
    readonly transaction: TTransaction;
  }): Promise<
    | { readonly outcome: 'CREATED'; readonly snapshot: OtpAggregateSnapshot<TState> }
    | { readonly outcome: 'EXISTING'; readonly aggregate: OtpIdempotentAggregate<TState> }
  >;
}
