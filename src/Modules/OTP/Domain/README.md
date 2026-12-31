# OTP Domain

**Status:** Pure domain foundation. No runtime adapter or external dependency.

## Dependency and folder rules

This layer is framework-agnostic TypeScript. It imports no NestJS, database,
Redis, Notification, Auth, User, PCCOTP, clock, random generator or crypto
provider. Time, identifiers, policy snapshots and cryptographic match outcomes
are explicit inputs. Infrastructure adapters are responsible for secure
randomness, keyed digesting, constant-time comparison, persistence and atomicity.

- `ValueObjects/`: immutable typed identifiers and value semantics.
- `Entities/`: identity-bearing domain entity base.
- `Events/`: immutable, versioned domain events.
- `Repositories/`: persistence and event-stream ports only; no adapter code.
- `Exceptions/`: stable domain error surface; infrastructure errors are
  translated at the application boundary.
- Existing aggregate and policy classes remain in the Domain root for
  compatibility during this foundation step. They are not persistence models.

## Domain model

- `OtpPolicy`: immutable validated policy snapshot and authorization guard.
- `OtpFlow`: aggregate root for consumer/purpose/flow/target; idempotency, resend
  cooldown and active transaction limits.
- `OtpTransaction`: aggregate root/entity for delivery and OTP lifecycle.
- `OtpAggregateRoot`: buffers domain events until the repository confirms an atomic commit.
- `OtpVerificationReceipt`: short-lived, one-time proof with strict bindings.
- `OtpDomainService`: pure factory/orchestration rules joining policy,
  transaction and receipt invariants.
- `OtpDomainError`: stable domain failure codes without sensitive data.

## Transaction lifecycle

```text
PENDING_DELIVERY ──accepted──> ISSUED ──valid──> VERIFIED ──consume──> CONSUMED
       │                         │                  │
       └──failed──> DELIVERY_FAILED              └──expiry──> EXPIRED
                                 ├──expiry──> EXPIRED
                                 ├──attempt limit──> LOCKED
                                 └──cancel──> CANCELLED
```

A failed code increments attempts. Reaching the policy limit locks the
transaction. Delivery failure never becomes an issued/verified transaction.
Expiry is evaluated against explicit time at every relevant transition.

## Events, reversibility and persistence

Domain events are immutable and append-only. Each event carries a stable event
ID, aggregate identity, schema version, sequence, occurrence time, correlation
and optional causation metadata. A correction or reversal MUST be a new
compensating event referencing `compensatesEventId`; historical events are
never edited or deleted. Compensation is a business/domain decision and does
not imply every event is automatically reversible.

Repository ports expose optimistic version/sequence checks. Implementations
must atomically compare the expected version, persist aggregate state and append
events; duplicate event IDs must be idempotent. A failed compare-and-set must
surface a concurrency conflict at the application boundary and must not
partially persist state or events. Snapshots are rebuildable projections, not
the authoritative event history when event sourcing is enabled.

## Security boundary

- Raw OTP and raw destination values are not domain data.
- The domain stores only opaque target bindings and code digests.
- Code comparison is performed by a trusted cryptographic port; the domain
  receives only its boolean outcome.
- The domain does not mint JWTs or consumer login challenges.
- A receipt binds consumer, purpose, flow and target, and carries assurance
  metadata. It is not an authorization grant by itself.
- Receipt consumption is one-time; replay and binding mismatch are rejected.
- Policy decisions are supplied as immutable snapshots; unavailable/unknown
  policy must be rejected by the application boundary (fail closed).

## Important concurrency requirement

Flow aggregates enforce configured limits within one loaded aggregate.
Persistence adapters must use atomic compare-and-set or transactions so
simultaneous processes cannot exceed active transaction, resend or attempt
limits, and cannot consume a receipt twice. The domain does not claim
cross-process atomicity.

## Deliberately deferred

No persistence, hashing, cryptography, code generation, delivery, scheduling,
consumer authentication, transport, logging or framework composition exists
in this domain layer.
