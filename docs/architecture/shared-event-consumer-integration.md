# Shared Event Consumer Integration Standard

The Shared EventAudit Inbox is a domain-neutral infrastructure contract. Domain modules depend on shared Inbox and consumer interfaces; they must not create private receipt collections, Redis consumer-group semantics, or duplicate-delivery rules.

## Ownership boundaries
- Producers publish immutable DomainEventEnvelope values through the Shared Event Outbox. eventId remains stable across retries and redelivery.
- Each logical consumer owns one stable globally unique consumerName. Replicas share that name and Redis consumer group; distinct business projections use distinct names.
- Shared Inbox owns receipt identity, payload fingerprinting, idempotency, admission quotas, capacity bounds and retention evidence.
- A handler performs MongoDB-local effects only, using the transaction session supplied by the Inbox. External effects go through a separate transactional Outbox.
- Redis ACK occurs only after the Inbox transaction commits. A failed ACK is safe: redelivery resolves to DUPLICATE and does not repeat local effects.
- Delivery is at-least-once. Do not claim exactly-once transport. Exactly-once business effects require the Inbox transaction and idempotent external-effect outboxes.

## Module integration
Import SharedEventInboxModule directly from Shared/EventAudit when a domain module needs only the new infrastructure. DomainEventInboxModule remains a compatibility composition that also exports the legacy Inbox token/service. Inject SharedMongoDomainEventInboxService or use RedisStreamDomainEventConsumer with an explicit DomainEventSchemaRegistry, handler and policy. Do not inject MongoDB collections directly into domain modules.

Every consumer must register a stable consumerName and explicit supported event names; a versioned Inbox policy (tenant requirement, envelope bound, admission limits, lifetime capacity and retention/replay window); versioned event payload schemas; a handler that uses the supplied MongoDB session; a distinct Redis group per logical consumer (replicas share that group); and reliability recording plus supervised worker lifecycle with graceful shutdown.

Never use a generic permissive policy for financial, irreversible, security-sensitive or tenant-scoped effects. Permanent receipts are the default for irreversible effects unless a separate permanent business uniqueness constraint is proven to provide equivalent replay protection.

## Legacy cutover protocol
1. Inventory every legacy consumer and its collection/key semantics.
2. Provision Shared Inbox collections and indexes with pnpm run migrate:shared-event-inbox. This is a non-destructive preparation step, not a data migration.
3. Reconcile legacy receipts using authoritative event identity. Legacy receipts without payloads cannot be assigned a trustworthy Shared Inbox fingerprint; do not fabricate one.
4. Quiesce the legacy consumer and wait for all in-flight transactions to finish.
5. Verify legacy and Shared receipt key parity and resolve collisions explicitly.
6. Switch one logical consumer to Shared Inbox. Never run legacy and Shared processing concurrently for the same consumer.
7. Verify duplicate delivery, handler rollback, Redis ACK failure, restart/recovery and tenant isolation before enabling additional replicas.
8. Keep the legacy receipt collection and rollback path until the new consumer passes its operational acceptance window. Do not delete historical receipts as part of cutover.

## Module onboarding checklist
A future module should only own its event schemas, consumerName, policy and domain handler. It must not add a new Inbox implementation, alter shared indexes, own Redis stream ACK logic, or depend on AWS. Shared infrastructure owns those concerns centrally.


## Hard cutover fencing

Both `MongoDomainEventInboxService` (Legacy) and
`SharedMongoDomainEventInboxService` (Shared) enforce
`InboxConsumerCutoverGate` within the same MongoDB transaction as receipt
creation and local effects. The shared state row is the serialization point:
each consume conditionally increments its fence only while its mode matches;
each transition uses a mode+generation compare-and-swap on that same row.
This is intentional write contention per consumer, not a process-local mutex,
so it applies across replicas and restarts. A missing state row defaults to
Legacy and cannot activate Shared processing.

The gate is not a substitute for operational quiescence of upstream event
production or external side effects. Handlers must still keep external work
behind a separate transactional outbox. A transition to QUIESCED waits for
transactions that already acquired the fence to finish or abort, then blocks
new Legacy and Shared transactions. Rollback must pass through QUIESCED and
must use fresh reconciliation evidence.
