# NPCC Phase 2 — Infrastructure and Persistence

**Branch:** `SuperFauther/UPCC-System`

## Objective

Provide durable, recoverable and concurrency-safe persistence for NPCC PCCUsers capabilities. A MongoDB transaction alone is not considered sufficient evidence of completion.

## Phase 1 audit — current conclusion

The Phase 1 domain foundation is implemented and its recorded CI run passed (47 tests, build and type-check). It is not accurate to describe the entire PCCUsers domain or module as complete.

Confirmed domain foundation:
- Eight aggregate types have lifecycle/snapshot/restore/version behavior.
- Security invariants include bounded scopes, explicit mutation capabilities, self-escalation and self-approval prevention.
- Domain events are versioned and repositories use optimistic version filters.
- The transactional committer writes aggregate state and outbox events atomically.

Not included in Phase 1:
- Legacy User/Auth migration and authorization cutover.
- Production data migration and deployment verification.
- Full application/API lifecycle and operational integration.

## Phase 2 workstreams

1. **Schema contract and indexes**
   - Validate every schema against its aggregate snapshot.
   - Verify unique identity keys, version fields, query indexes and immutable event records.
   - Add schema/index migration preflight and postflight checks.
2. **Repository adapters**
   - Verify all repository ports are implemented and registered.
   - Add round-trip, not-found, duplicate-create, update and stale-write tests per adapter.
3. **Event persistence**
   - Enforce same-connection transactional state/outbox writes.
   - Use snapshot reads, primary routing and majority write concern.
   - Verify append-only event behavior, ordering, uniqueness and rollback.
4. **Idempotency**
   - Define scoped idempotency keys, canonical request fingerprints, retention, replay semantics and conflict behavior.
   - Integrate the idempotency boundary with application commands and the same database transaction.
5. **Concurrency**
   - Exercise simultaneous creates/updates, duplicate commands, transient transaction retries and unknown commit outcomes.
6. **Consistency and recovery**
   - Verify transaction-capable topology, index readiness, migration safety, backup/restore expectations and fail-closed behavior.
7. **Domain-to-infrastructure wiring**
   - Verify dependency injection and ensure application/domain code depends on ports, not MongoDB models.

## Initial hardening applied

The aggregate committer now:
- Rejects state and event models attached to different Mongoose connections.
- Uses primary read preference, snapshot read concern and majority write concern for its transaction.
- Retains its existing fail-closed transaction behavior and only acknowledges in-memory events after successful commit.

## Completion gate

Phase 2 is complete only after all eight repository adapters have adapter-level integration coverage; idempotency is enforced at application-command boundaries; transaction/concurrency/fault-injection tests pass on a replica set; schema migrations are preflighted and verified; and the full build plus relevant CI workflows pass.

No production migration or production-readiness claim is implied by this document.


## Stage 2 — MongoDB connection hardening

Implemented on the branch:
- Integration coverage rejects state and outbox models backed by different Mongoose connections before opening a transaction; it verifies neither collection is written and pending domain events remain available.
- Integration coverage closes the original Mongo connection before a commit attempt, verifies the failed attempt does not acknowledge pending events, then retries the same aggregate/event identity through a fresh connection and verifies exactly one state record and one outbox event.
- CI replica-set bootstrap now fails explicitly if MongoDB ping readiness or PRIMARY election does not complete within the bounded wait. It no longer proceeds silently after readiness timeout.

Validation boundary:
- These are committed tests and CI configuration; they are not reported as passing until the new workflow run completes successfully.
- Connection recovery is tested through a fresh Mongoose connection after a closed connection. It does not yet simulate network partitions, primary step-down, packet loss, or ambiguous commit acknowledgements.
- No production/shared database was accessed.

