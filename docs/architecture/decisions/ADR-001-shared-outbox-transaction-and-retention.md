# ADR-001: Shared Outbox Transaction Boundary and Event Retention

- Status: Accepted; Phase 2 dispatcher extension implemented
- Date: 2026-12-03
- Scope: `src/Shared/EventAudit`

## Context

The shared infrastructure needs durable event persistence without importing business-module models. A business mutation must never commit while its integration event is lost. The repository's Seller Application currently uses an embedded outbox in its aggregate document and MongoDB compare-and-set/lease logic. That implementation remains a compatibility surface and is not migrated or dual-published by this decision.

## Decision: transactional outbox collection

The shared outbox uses a dedicated MongoDB collection. The application service owns the transaction boundary and passes the same active `ClientSession` to both its business write and `OutboxPersistencePort.append`. The adapter rejects append calls without an active transaction.

This gives a clear invariant: aggregate write and outbox insert commit or roll back together. No network publication is allowed inside the transaction callback. A future dispatcher reads committed outbox rows and delivers them at least once.

For aggregates whose business state and event queue are intentionally embedded in the same Mongo document, a module may continue to use a single-document atomic update/CAS adapter. It must not dual-write to the shared collection. Migration requires explicit parity and rollback evidence.

## Claim and fencing

Claims are atomic MongoDB find-and-update operations inside a MongoDB transaction. Each claim increments a monotonic `leaseGeneration`, installs a fresh random `leaseToken`, `attemptId` and bounded `leaseUntil`, and inserts a durable delivery-attempt record in the same transaction. If an expired lease is reclaimed, the prior STARTED attempt is marked ABANDONED and the new attempt is created atomically. Production eligibility and lease fencing use MongoDB server time to avoid worker clock skew.

Acknowledge, retry and terminal failure update the Outbox row and finish the matching STARTED attempt in one transaction. The update matches event ID, PROCESSING state, token, generation, current attempt ID and an unexpired lease. A stale worker therefore cannot overwrite a newer claim or finish its attempt. The retry budget is enforced by the persistence boundary; an expired final attempt is terminalized as FAILED rather than claimed beyond the configured budget.

Delivery is at-least-once. A crash after external acceptance but before acknowledgement can cause redelivery; consumers must deduplicate by stable `eventId`. Each retry/recovery gets a new `attemptId`, while `eventId` and `operationId` remain stable. Publisher success means the transport durably accepted the message; it does not mean the consumer completed its transaction. The dispatcher uses bounded concurrency/batch size, publish timeout, normalized error classification and capped exponential full-jitter retry. A timeout cannot guarantee that a remote publisher stopped; late acceptance can still cause duplicate delivery and therefore requires consumer idempotency.

## Event retention registration

Every registered event schema version must declare a versioned policy:

- `TTL`: bounded retention duration, calculated from `occurredAt`.
- `PERMANENT`: no automatic expiry.

The policy also carries a decimal-string `retentionScore` so values larger than JavaScript's safe integer range remain exact. The value is bounded to 128 digits as an input-safety limit. The score is metadata for later tiering/prioritization and does not override the retention mode or deletion safety rules.

The resolved policy is snapshotted into the outbox row at append time. Registry changes do not retroactively shorten the lifetime of existing events. A legal hold, permanent mode, or any status other than PUBLISHED blocks purge.

## Why no MongoDB TTL index

A TTL index cannot condition deletion on delivery status, lease ownership, legal holds, tenant-specific retention overrides or dependent cleanup. MongoDB TTL deletion is asynchronous. Therefore retention is enforced by a bounded explicit purge operation whose delete predicate rechecks all safety conditions at deletion time.

## Initial policy examples

- Login telemetry/event: TTL (for example, 30 days), subject to privacy/security and jurisdictional requirements.
- Order creation/lifecycle record: PERMANENT at the event-store layer until an approved legal/privacy retention schedule supersedes it.

PERMANENT is a conservative technical setting, not a universal legal conclusion that order data must be kept forever. Personal data minimization, statutory accounting periods, erasure rights and legal holds require a separate domain/legal policy before production.

## Consequences

- Producers must use MongoDB transactions and pass one session to both writes.
- MongoDB must run as a replica set or sharded cluster supporting transactions.
- The shared outbox adapter is independent of Seller Application and transport.
- Existing Seller Application embedded outbox remains untouched during Phase 1.
- Retention cannot delete undelivered, leased, failed, held or permanent events. When an eligible TTL Outbox event is purged, its delivery-attempt records are deleted in the same transaction so retention does not leave orphaned attempt metadata.
- Dispatcher, consumer inbox, audit signing and production migration remain separate delivery phases.


## Decision: shared transactional consumer Inbox

The shared Inbox stores one compact receipt per `(consumerName,eventId)`. Its unique index is global to the consumer key, not tenant-scoped: a caller cannot multiply receipts by changing tenantId. The receipt stores immutable event metadata and a SHA-256 fingerprint of a canonical serialization of the complete immutable envelope, including payload, tenant, operation, correlation, schema and causation fields. The payload itself is never stored in the receipt. Reuse of an eventId with a different fingerprint is rejected as an identity conflict. A duplicate receipt is acknowledged only when its persisted state is PROCESSED; a non-final/corrupt receipt is surfaced for investigation, never silently treated as completed.

Receipt insertion, admission quota increments, local MongoDB effects and the transition from PROCESSING to PROCESSED run in one MongoDB transaction. External network effects remain forbidden inside the callback and must be represented by a downstream Outbox. Duplicate-key handling is limited to the named Inbox unique index; unrelated business unique-key errors are propagated.

### Storage-abuse controls

Every shared consumer must explicitly register a versioned policy; there is no implicit fallback policy (the exported legacy permanent policy must be selected deliberately). Each policy defines a maximum canonical envelope size, a consumer-wide event admission budget, a tenant budget, and hard lifetime receipt caps for both consumer and tenant. The lifetime counters are transactionally incremented with each new receipt. When a TTL receipt is purged, its consumer and tenant capacity counters are decremented in the same transaction; zero-count tenant counters are removed. PERMANENT receipts consume capacity permanently. Reaching a cap backpressures new unique events rather than deleting idempotency evidence. Admission buckets use unique per-window keys, MongoDB server time and bounded TTL cleanup; they are incremented inside the same transaction as receipt/effects. Receipt timestamps, TTL expiry and purge eligibility are also fenced by MongoDB server time so worker clock skew cannot open extra quota windows or cause early deletion. A quota rejection aborts the transaction, so it leaves neither a receipt nor a charged counter. The consumer-wide budget prevents attackers from bypassing storage limits by rotating tenant identifiers; tenant-scoped limits additionally isolate noisy tenants. Consumers requiring tenant isolation must set `requireTenantId`.

The policy is not a substitute for authenticating the producer and deriving tenantId from trusted identity. Untrusted payload fields must never establish tenant scope.

### Inbox retention

PERMANENT receipts are compact idempotency tombstones and are not automatically deleted. TTL is allowed only when its duration exceeds the consumer's maximum automatic redelivery and manual replay window by at least 60 seconds. TTL consumers must supply occurredAt, and the Inbox rejects events older than the configured replay window (or more than 60 seconds in the future) using MongoDB server time. Only expired PROCESSED TTL receipts may be removed by a bounded explicit purge. PROCESSING receipts and PERMANENT receipts are never purged. Admission counters are short-lived operational data and may use a TTL index.

There is no mathematically safe way to both forget an idempotency key and guarantee that an arbitrarily old replay can never reapply an effect. Therefore financial/irreversible consumers must use PERMANENT receipts or an independently permanent business uniqueness constraint. TTL is appropriate only for consumers whose replay horizon is explicitly bounded.

### Legacy compatibility and migration

The existing `domain_event_inbox` collection is retained unchanged while the new shared Inbox uses `shared_domain_event_inbox`. The migration creates and verifies new collections/indexes but does not copy historical receipts: the legacy collection did not store the full immutable envelope or payload fingerprint, so a trustworthy fingerprint cannot be reconstructed from old rows. Consumers must remain on the legacy path until receipt history has been reconciled and a controlled cutover is approved. Never run one logical consumer through both Inbox collections concurrently.
