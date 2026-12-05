# Shared Domain Event Inbox Migration

Run this non-destructive migration before enabling a consumer on the shared Inbox:

```sh
MONGO_URI="mongodb://.../database?replicaSet=rs0" pnpm run migrate:shared-event-inbox
```

The target must be a MongoDB replica set or sharded cluster with transaction support.

The script creates and verifies:

- `shared_domain_event_inbox`: unique `(consumerName,eventId)` receipt index and bounded retention lookup index.
- `shared_domain_event_inbox_admission`: unique per-consumer/per-scope/per-window quota index and TTL cleanup for short-lived admission buckets.
- `shared_domain_event_inbox_capacity`: unique per-consumer/per-scope lifetime receipt counters.

The migration does not copy, delete, rewrite or infer fingerprints for legacy records. It reports the count of records in `domain_event_inbox`. Those historical records lack a canonical payload fingerprint, so silently importing them would falsely claim full identity verification. Keep each existing consumer on the legacy service until its receipt history is reconciled and its cutover is explicitly approved.

Before cutover:
1. Register an explicit consumer policy (retention, maximum replay horizon, maximum envelope bytes, global quota, tenant quota and tenant requirement).
2. Ensure the producer authenticates the event and tenant identity before calling the Inbox.
3. Stop the legacy consumer and drain its in-flight transactions.
4. Reconcile existing receipt keys against the new collection. Resolve collisions manually; do not discard or guess.
5. Switch that consumer once, then verify duplicate, rollback and replay behavior.

Never let one logical consumer process the same event through both legacy and shared Inbox collections. PERMANENT receipts are required for financial or irreversible effects unless an independent permanent business uniqueness constraint provides the same replay protection. TTL receipts are safe only when their retention exceeds the maximum automatic redelivery/manual replay window by at least 60 seconds. TTL consumers must provide occurredAt; the Inbox rejects stale deliveries outside that window and timestamps/expiry are calculated from MongoDB server time.

Admission quotas and lifetime capacity counters are transactionally charged with the receipt and local effect. A rejected event leaves no receipt and no consumed quota/capacity. The consumer-wide limit prevents tenant-ID rotation from bypassing the total storage budget; tenant limits prevent one authenticated tenant from monopolizing the consumer's budget. PERMANENT receipts consume lifetime capacity permanently. Eligible TTL purge decrements counters atomically; if capacity is exhausted, new unique events are rejected rather than deleting idempotency evidence.

## Read-only per-consumer migration assessment

After provisioning the indexes, inspect consumer-by-consumer receipt state without changing data:

```sh
MONGO_URI="mongodb://.../database?replicaSet=rs0" pnpm run audit:shared-event-inbox-migration
```

The assessment reports legacy/shared receipt counts, overlapping event IDs and the unique Inbox index readiness. It refuses non-test databases unless `ALLOW_PRODUCTION_READ_ONLY_AUDIT=true` is explicitly set. Its statuses are diagnostic only: even a consumer with no legacy receipts still requires an operator-confirmed quiescence window and a tested rollback plan before cutover. An overlap is never auto-resolved. The assessment is read-only and does not copy, rewrite or delete receipts.


## Per-consumer hard cutover gate

The Legacy and Shared Inbox implementations now share a MongoDB-backed
`shared_event_inbox_cutover_state` record keyed by stable `consumerName`.
A missing record is interpreted as `LEGACY`; Shared processing is therefore
closed by default. Both processing paths increment the same state document
inside their business transaction. A mode transition updates that same
document with compare-and-swap on both mode and generation. MongoDB write
conflicts serialize a transition against in-flight consumes: an accepted
transition cannot overtake a consume transaction that already acquired the
fence, and a consume cannot commit after a conflicting mode change.

Allowed transitions are deliberately narrow:

- `LEGACY -> QUIESCED -> SHARED` for migration.
- `SHARED -> QUIESCED -> LEGACY` for controlled rollback.

Each transition requires an actor, reason, and reconciliation evidence and
appends an immutable generation record to `shared_event_inbox_cutover_audit`
in the same transaction. Stale generations fail closed. Do not switch a
consumer directly between modes. `QUIESCED` blocks both processors.

Use the Shared Inbox composition service's `transitionConsumerCutover` and
`getConsumerCutoverState` methods for operator-controlled transitions. Before
entering `SHARED`, stop intake, drain active handlers, run the per-consumer
read-only migration assessment, reconcile receipt identity, and record the
evidence identifier. Legacy receipts without payload remain Legacy history;
the gate does not synthesize Shared fingerprints or copy them automatically.
