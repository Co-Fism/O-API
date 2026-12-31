# OTP Domain

**Status:** Framework-independent domain foundation. Shared EventAudit integration lives outside this folder.

## Structure

- `Entities/`: immutable Flow identity, transaction and verification receipt aggregates, shared entity/aggregate base.
- `Policies/OtpPolicy.ts`: immutable policy snapshot and issuance guard.
- `Services/OtpDomainService.ts`: transaction admission and receipt creation invariants.
- `ValueObjects/`: immutable typed identifiers and value semantics.
- `Events/OtpDomainEvent.ts`: immutable OTP domain facts.
- `Repositories/OtpAggregateRepository.ts`: aggregate-state and durable idempotency persistence ports; event persistence belongs to Shared/EventAudit.
- `Exceptions/OtpDomainError.ts`: stable domain error codes.
- `OtpDomainTypes.ts`: domain snapshots, metadata and discriminated domain types.

The Domain imports no NestJS, MongoDB, Redis, Auth, User, Notification, clock,
random generator or cryptographic provider. Event IDs, operation IDs, time and
verification outcomes are supplied by trusted application ports.

## Aggregate boundaries and lifecycle

- `OtpTransaction` is an Aggregate Root for one issuance attempt. It owns
  delivery, verification, attempt, expiry, lock, cancellation and consumption
  transitions.
- `OtpVerificationReceipt` is an independent Aggregate Root for a short-lived,
  one-time proof bound to consumer, purpose, flow, target and correlation. It is
  not an authorization grant. Receipt issue, consume, revoke and expiry are
  separate domain events.
- `OtpFlow` is an immutable Entity, not an Aggregate Root. It owns only flow
  identity/binding and validates admission against a consistent state snapshot.
  It does not retain transaction objects, process-local idempotency maps or
  transaction event buffers.
- `OtpDomainService` enforces policy, flow admission and receipt creation
  invariants.

```text
PENDING_DELIVERY -> ISSUED -> VERIFIED -> CONSUMED
       |              |          |
       +-> DELIVERY_FAILED       +-> EXPIRED
                      +-> LOCKED / CANCELLED / EXPIRED

Receipt: ACTIVE -> CONSUMED | REVOKED | EXPIRED
```

Domain transitions record immutable events. Event IDs and operation IDs must
be UUIDs supplied by the application; the domain does not generate identifiers
or read the system clock. Event correlation is bound to the originating
transaction and receipt. Corrections are represented by a new compensating
event referencing the original event; history is never rewritten or deleted.
Raw OTP, code digest and raw destination are never included in event payloads.

## Durable idempotency and flow admission

The transaction repository contract scopes idempotency by consumer, purpose,
flow and idempotency key, and compares an application-computed opaque request
fingerprint. Same key and fingerprint returns the original transaction;
different fingerprint must fail with an idempotency conflict.

Idempotency lookup precedes flow admission so a valid retry is not blocked by
current cooldown or capacity. For a new request, active-flow capacity and
resend cooldown must be reserved atomically with transaction creation in the
caller-owned persistence transaction. Process-local maps and stale snapshots
are not concurrency controls.

## Shared EventAudit integration

`Infrastructure/EventAudit/OtpEventAuditAdapter.ts` is the only bridge to the
central `Shared/EventAudit` engine. It registers versioned transaction and
receipt lifecycle schemas, maps domain facts to the canonical
`DomainEventEnvelope`, and appends Outbox and COMMITTED audit evidence through
`TransactionalEventAuditAppender` using the caller's active Mongo transaction.

The adapter does not publish to Redis. The existing shared dispatcher owns
post-commit delivery, retry and recovery. A failed append must abort the same
business transaction. Aggregate event buffers are cleared only after commit,
via `markCommitted`.

The OTP module composition root, Application Unit of Work and Mongo repository
are not yet implemented in this foundation branch. The adapter is
contract-tested but is not wired into a running OTP module.

## Persistence and concurrency

Repository implementations must atomically compare expected aggregate version
and persist each state snapshot. The application must append pending domain
events through the shared EventAudit adapter using the exact same transaction.
A stale aggregate write or failed Outbox/Audit append aborts the whole
transaction. The OTP module must not create a second event store.

Flow cooldown and concurrency limits, attempt counts, durable idempotency and
one-time receipt consumption require cross-process atomicity. In-memory domain
checks validate business rules but do not provide that guarantee; Phase 3
Persistence must enforce it with database constraints and transactional updates.

## Failure and privacy boundaries

Infrastructure failures are translated at the application boundary. Unknown
policy, unavailable persistence, failed delivery, expired proof, binding
mismatch, replay and concurrency conflicts fail closed. Event payloads contain
only bounded operational metadata; no raw OTP, target, phone, email or code
digest is emitted.
