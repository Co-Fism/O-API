# OTP Domain

**Status:** Framework-independent domain foundation. Shared EventAudit integration lives outside this folder.

## Structure

- `Entities/`: OTP flow, transaction, verification receipt and shared entity/aggregate base.
- `Policies/OtpPolicy.ts`: immutable policy snapshot and issuance guard.
- `Services/OtpDomainService.ts`: domain-level transaction and receipt creation invariants.
- `ValueObjects/`: immutable typed identifiers and value semantics.
- `Events/OtpDomainEvent.ts`: immutable OTP domain facts.
- `Repositories/OtpAggregateRepository.ts`: aggregate-state persistence port only; event persistence belongs to Shared/EventAudit.
- `Exceptions/OtpDomainError.ts`: stable domain error codes.
- `OtpDomainTypes.ts`: domain snapshots, metadata and discriminated domain types.

The Domain imports no NestJS, MongoDB, Redis, Auth, User, Notification, clock,
random generator or cryptographic provider. Event IDs, operation IDs, time and
verification outcomes are supplied by trusted application ports.

## Domain model and lifecycle

- `OtpPolicy` validates immutable policy snapshots.
- `OtpFlow` enforces consumer/purpose/flow/target binding, idempotency,
  resend cooldown and active transaction limits.
- `OtpTransaction` owns delivery, verification, attempt, expiry, lock,
  cancellation and consumption transitions.
- `OtpVerificationReceipt` is a short-lived, one-time proof bound to consumer,
  purpose, flow and target. It is not an authorization grant.
- `OtpDomainService` enforces policy and receipt creation invariants.

```text
PENDING_DELIVERY -> ISSUED -> VERIFIED -> CONSUMED
       |              |          |
       +-> DELIVERY_FAILED       +-> EXPIRED
                      +-> LOCKED / CANCELLED / EXPIRED
```

Transaction lifecycle transitions and successful flow registrations record
immutable domain events. Event IDs and operation IDs must be UUIDs supplied by the application;
the domain does not generate identifiers or read the system clock. Event
correlation is bound to the originating transaction. Corrections are represented
by a new compensating event referencing the original event; history is never
rewritten or deleted. Raw OTP, code digest and raw destination are never included
in event payloads.

## Shared EventAudit integration

`Infrastructure/EventAudit/OtpEventAuditAdapter.ts` is the only bridge to the
central `Shared/EventAudit` engine. It registers versioned OTP event schemas,
maps domain facts to the canonical `DomainEventEnvelope`, and appends both
Outbox and COMMITTED audit evidence through `TransactionalEventAuditAppender`
using the caller's active Mongo transaction.

The adapter does not publish to Redis. The existing shared dispatcher owns
post-commit delivery, retry and recovery. A failed append must abort the same
business transaction. The aggregate event buffer is cleared only after the
transaction commits, via `markCommitted`.

The OTP module composition root and Mongo repository are not yet implemented
in this foundation branch, so the adapter is available and contract-tested but
not yet wired into a running OTP module. Receipt-specific lifecycle events are
also deferred until receipt persistence and its transaction boundary are added.

## Persistence and concurrency

Repository implementations must atomically compare expected aggregate version
and persist the state snapshot. The application must append pending domain
events through the shared EventAudit adapter using the exact same transaction.
A stale aggregate write or failed Outbox/Audit append aborts the whole transaction.
The OTP module must not create a second event store. Flow
cooldown and concurrency limits, attempt counts and one-time receipt consumption
must be enforced with cross-process atomicity; in-memory aggregate checks alone
do not provide that guarantee.

## Failure and privacy boundaries

Infrastructure failures are translated at the application boundary. Unknown
policy, unavailable persistence, failed delivery, expired proof, binding
mismatch, replay and concurrency conflicts fail closed. Event payloads contain
only bounded operational metadata; no raw OTP, target, phone, email or code
digest is emitted.
