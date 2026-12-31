# OTP Domain

**Status:** Pure domain foundation. No runtime adapter or external dependency.

## Dependency rule

This layer is framework-agnostic TypeScript. It imports no NestJS, database,
Redis, Notification, Auth, User, PCCOTP, clock, random generator or crypto
provider. Time, identifiers, policy snapshots and cryptographic match outcomes
are explicit inputs. Infrastructure adapters are responsible for secure
randomness, keyed digesting, constant-time comparison, persistence and atomicity.

## Domain model

- `OtpPolicy`: immutable validated policy snapshot and authorization guard.
- `OtpFlow`: consumer/purpose/flow/target aggregate; idempotency, resend
  cooldown and active transaction limits.
- `OtpTransaction`: aggregate root for delivery and OTP lifecycle.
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
