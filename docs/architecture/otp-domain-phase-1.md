# OTP Domain — Phase 1 boundary and acceptance

## Scope

The OTP Domain is framework-free and deterministic. It owns OTP business invariants and state transitions only. It must not import MongoDB, Redis, NestJS, clocks, random generators, cryptographic implementations, provider SDKs, or transport concerns.

## Aggregate boundaries

### OtpTransaction — Aggregate Root

One issuance attempt is one independent aggregate. It owns delivery acceptance/failure, verification attempts, lockout, expiry, cancellation, verification and transaction consumption. Its version and uncommitted domain events are committed with its state by the Application Unit of Work.

A transaction does not mutate or retain a Flow aggregate. The opaque code digest and target binding remain private to the aggregate snapshot and are excluded from event payloads.

### OtpVerificationReceipt — Aggregate Root

A receipt is an independently persisted, one-time proof. It has its own version and lifecycle events for issue, consume, revoke and expiry. Its consumption must use optimistic concurrency / atomic compare-and-set in Persistence so two concurrent consumers cannot both succeed.

Binding checks are read-only. Expiry is an explicit state transition (expire) so an expiry event is not lost through a check that mutates state and then throws.

### OtpFlow — immutable Entity, not an Aggregate Root

A Flow identifies the consumer, purpose, flow ID and opaque target binding. It validates transaction ownership and evaluates flow admission against a consistent state snapshot.

It deliberately does not hold a Map of transactions, an idempotency index, event buffers or transaction lifecycle state. Transactions are their own aggregate roots. This avoids nested aggregate roots and in-memory state that cannot survive restarts or coordinate multiple API instances.

Flow-wide limits are evaluated in Domain and must be reserved atomically by the transaction repository inside the caller's transaction. A stale in-memory count is never sufficient.

## Durable idempotency and concurrency contract

The transaction repository port requires:

- A unique idempotency scope over consumerId + purpose + flowId + idempotencyKey.
- An application-computed opaque request fingerprint over normalized caller intent: consumer, purpose, flow, target binding, channel, assurance, assertion kind and policy-relevant requested parameters.
- Exclude generated transaction IDs, OTP/code digests, event IDs and timestamps from the fingerprint. Resolve idempotency before generating a new OTP or invoking a provider.
- Same scope + same fingerprint returns the original transaction.
- Same scope + different fingerprint is an idempotency conflict.
- Lookup and creation happen in the caller's transaction.
- Idempotency lookup is evaluated before flow admission: an identical retry returns the original transaction even when the flow is currently at capacity or inside cooldown.
- Active-flow capacity and resend cooldown are reserved atomically with transaction creation.

The Mongo implementation in Phase 3 must enforce these rules with database constraints and transactional conditional updates, not process-local maps or read-then-write checks.

## Event ownership

Transaction and receipt aggregate events are appended through the existing Shared EventAudit adapter. OTP does not own a parallel event store, outbox, dispatcher, audit store or Redis publisher. The Application Unit of Work calls markCommitted only after aggregate persistence and Shared EventAudit append have committed atomically.

Registered receipt lifecycle events:

- Otp.VerificationReceiptIssued
- Otp.VerificationReceiptConsumed
- Otp.VerificationReceiptRevoked
- Otp.VerificationReceiptExpired

Flow admission is a decision, not a persisted Flow lifecycle event. The authoritative transaction and receipt events remain on their respective aggregates.

## Phase 1 validation

Pure domain test command:

```powershell
pnpm run test:otp-domain:comprehensive
```

This command runs only the OTP Domain unit suites and does not require MongoDB, Redis, NestJS, external providers or network access.

Architecture / Shared EventAudit contract suite:

```powershell
pnpm exec tsx --test tests/otp-domain-architecture.test.ts
```

TypeScript project build:

```powershell
pnpm run build
```

Phase 1 is considered implementation-complete only when the pure domain tests, architecture contract tests and TypeScript build pass without weakening or skipping tests. Persistence atomicity, restart recovery and concurrent multi-instance behavior are Phase 3 acceptance criteria, not claims of this phase.
