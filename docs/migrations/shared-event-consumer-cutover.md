# Shared Event Consumer Cutover — Phase 3

## Scope and safety boundary

Phase 3 migrates one logical consumer at a time to the Shared Redis Streams + transactional Shared Inbox runtime. It does not introduce dual publishing, dual consumption, or an automatic copy of legacy receipts. Every consumer remains on its current path until its business effect, event identity, retention, and rollback behavior have explicit evidence.

Run the static source inventory with:

```sh
pnpm run audit:shared-event-consumers
```

The inventory parses TypeScript ASTs and reports literal `emit`/`emitAsync` producers, `@OnEvent` consumers, unpaired events, and dynamic event names. Dynamic names are intentionally surfaced as unresolved evidence; the tool does not guess the event name.

## Initial repository inventory

The current source tree contains these local event-consumer patterns:

| Event | Current consumer | Effect | Cutover readiness |
|---|---|---|---|
| `PaymentSucceededEvent` | Order service | Marks order paid and reduces product stock | BLOCKED: payment/inventory idempotency and transaction/session propagation must be proven first |
| `UserRegisteredEvent` | Notification handler | Sends SMS and email | BLOCKED: external delivery requires a dedicated transactional notification outbox and provider idempotency/reconciliation |
| `OrderPaidEvent` | Notification handler | Sends SMS and email | BLOCKED: external delivery requires a dedicated transactional notification outbox and provider idempotency/reconciliation |
| `OrderStatusChangedEvent` | Notification handler | Sends SMS | BLOCKED: external delivery requires a dedicated transactional notification outbox and provider idempotency/reconciliation |

Several producers use `event.constructor.name`, so their event names are dynamic from a static source-analysis perspective. The audit reports those sites separately; they require explicit schema and producer mapping before Shared registration.

Seller Application is currently a durable **producer**, not a discovered local consumer: its business mutation and embedded `domainEventOutbox` entry are stored together, then `dispatchDomainEventOutbox` and manual replay call `EventEmitter2.emitAsync`. Its events include the four versioned lifecycle event names and `SellerApplicationLifecycleEvent`. No current `@OnEvent` subscriber for those Seller Application event names was found in the source inventory.

## Required work before each consumer cutover

1. Assign a stable, globally unique `consumerName`, explicit supported event names, schema versions, tenant policy, quotas, capacity, retention, and replay horizon.
2. Prove the producer's `eventId`, `operationId`, `occurredAt`, correlation and tenant identities are durable and stable across retries. Never infer historical values or fabricate missing identity.
3. Make the handler's MongoDB-local effects use the Inbox transaction session. Every irreversible or financial effect also needs a permanent business uniqueness constraint or equivalent atomic idempotency guard.
4. Put SMS/email/provider calls behind a separate transactional external-effect outbox. Never perform an external call inside an Inbox transaction.
5. Reconcile legacy receipt identities, quiesce and drain the old path, then transition the consumer through `QUIESCED` to `SHARED` using the hard cutover gate and evidence ID.
6. Prove duplicate delivery, concurrent replicas, crash before/after commit, ACK failure, poison quarantine, restart recovery, tenant isolation, rollback, and no dual processing.

## Phase 3 execution order

- **3.0 Inventory and readiness:** automate producer/consumer discovery and record effect-specific blockers. No business consumer is switched in this substage.
- **3.1 Consumer runtime composition:** wire supervised Shared Redis Stream workers, schema registry, reliability recording and shutdown into the application composition root without enabling any consumer by default.
- **3.2 First eligible consumer:** choose only after its business transaction and idempotency proof are complete. Do not choose a financial or external-notification consumer while its blockers remain open.
- **3.3 Controlled per-consumer migration:** one consumer at a time, with reconciliation evidence and rollback acceptance.
- **3.4 Observability and operational acceptance:** metrics, alerts, runbooks and retention/replay controls.

## Current decision

Phase 3 has started with 3.0. No consumer has been cut over. The current Order and Notification consumers are explicitly not eligible for direct migration: the former changes order and stock state after payment, while the latter performs external SMS/email delivery. Seller Application's embedded producer outbox also cannot be dual-published into the Shared Outbox; its business writes must be refactored to append to the Shared Outbox in the same MongoDB transaction before producer cutover can be considered.
