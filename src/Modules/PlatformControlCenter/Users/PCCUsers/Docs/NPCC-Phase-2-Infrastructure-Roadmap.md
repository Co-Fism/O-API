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
- Legacy User compatibility-field migration, Auth/User OTP contract migration and authorization cutover.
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



## Stage 3 — final mapper, transaction-boundary and concurrency hardening

Implemented on the branch; validation is pending the workflow run for these commits:

- Added `PCCUsersMongoMapper` as an infrastructure-only persistence boundary. It clones plain persistence snapshots, preserves valid Date values, rejects cyclic/unsupported values, and strips Mongo metadata (`_id`, `__v`, timestamps) when mapping documents back to domain-facing records.
- Routed aggregate state snapshots and outbox event records through the mapper.
- Routed document-to-domain restoration for all eight aggregate repository adapters (AccessChangeRequest, AccessPolicy, DelegationGrant, LevelDefinition, PermissionCatalog, RoleDefinition, UserAccessProfile and UserGroup) through the same metadata-stripping/deep-cloning boundary.
- Hardened user provisioning: registry and event models must share the exact same Mongoose connection; the transaction uses primary read preference, snapshot read concern and majority write concern.
- Added a simultaneous first-write race test. Two independent aggregate instances attempt to create the same identity/version; the required result is exactly one state row, one outbox event, one acknowledged aggregate and one aggregate retaining its pending event.
- Added mapper boundary tests and a provisioning connection-mismatch test.

Remaining final-stage gates (not yet claimed complete):
- Adapter-level round-trip and lifecycle coverage for every repository port, including duplicate identity, not-found, stale update and schema/index contracts. Mapper adoption is in place; full adapter behavior coverage remains open.
- Application-command idempotency with canonical request fingerprint, replay/conflict behavior and durable storage in the same transaction. The provisioning event key is not a substitute for general command idempotency.
- Replica Set primary step-down/failover and controlled transient/unknown-commit fault injection.
- Full DI/module wiring verification and migration/index preflight/postflight checks.
- Successful CI for the latest final-stage commits.

The current race test covers concurrent first creation only. It does not prove all update races, network partition behavior, primary failover, or ambiguous commit acknowledgement. No production/shared database was accessed.


## Stage 4 — concurrency, fault injection and persistence contracts

Added to the branch; CI validation is pending:

- Concurrent update test: two independent aggregate instances load the same expected version and race to update it. Exactly one update and its outbox event may commit; the losing aggregate must retain its pending event.
- Controlled transient transaction failure: a one-shot MongoDB TransientTransactionError is injected into the outbox insert path. The driver transaction helper must retry without duplicating state or events.
- Non-retryable outbox write failure: the test verifies the preceding aggregate state write is rolled back and pending events remain unacknowledged.
- Ambiguous commit acknowledgement: a one-shot UnknownTransactionCommitResult is injected at commitTransaction; the driver must resolve the commit without duplicate state/event records.
- Schema contracts: strict mode, aggregate version fields, identity paths, and unique identity/event indexes are asserted for the PCCUsers persistence schemas.
- Module wiring contract: all eight aggregate repository tokens must be registered by PCCUsersModule.
- Added pnpm run audit:pcc-users-persistence, a read-only replica-set/sharded-topology audit. It checks collection presence, schema-declared index parity and duplicate values that would block unique indexes. It never creates, drops, or mutates indexes or records.

Validation boundaries and remaining gates:

- The new tests and audit command are committed code, not a passing result until the latest CI run completes. The index audit has not been run against any shared or production database.
- These controlled failpoints validate driver retry/rollback paths on the CI replica set. They do not prove a multi-node primary election/step-down, network partition, packet loss, or process crash at every transaction boundary.
- The eight repository adapters are wired and mapper-backed, but full adapter-specific round-trip/lifecycle tests (save/find, duplicate identity, not-found, stale version and query behavior) remain outstanding.
- General application-command idempotency remains outstanding: scoped keys, canonical request fingerprints, replay/conflict semantics, durable retention, and atomic coupling with the actual application command transaction are not yet implemented. The provisioning event key is not a substitute.
- Migration preflight/postflight must be run and reviewed against a dedicated staging replica set with an approved backup/restore procedure before any production migration.
- Phase 2 remains open until these gates and the full CI workflow are green.


## Stage 5 — registration command idempotency and three-member failover validation

Validated by the latest green CI run on commit `f6f27f7d670b2b2acc6f25ed1fd80d9a78f1b219`:

- PCC user registration now accepts a caller idempotency key (with a deterministic default for existing callers).
- A SHA-256 request fingerprint binds the command name, user ID and actor ID. Reusing the same key and fingerprint replays the stored result; reusing the key with a different request returns `PCC_USERS_IDEMPOTENCY_CONFLICT`.
- The idempotency receipt, registry projection and outbox event are committed in the same MongoDB transaction. Receipts have a 30-day TTL and a unique `(commandName, idempotencyKey)` index.
- Tests cover replay, changed-request conflict and concurrent duplicate registration converging to one registry row, one outbox event and one receipt.
- CI now runs against a three-member MongoDB replica set. A primary step-down/election test verifies that PCCUsers can reconnect and commit state plus outbox after a new primary is elected.
- The CI persistence audit now checks 11 schema collections, including the idempotency receipt collection.
- Latest CI: 61 tests passed, 0 failed, 0 skipped; primary failover test passed; read-only index audit passed; full application build/type-check passed.

Remaining Phase 2 acceptance gates — do not mark the phase complete yet:

1. General idempotency must be applied at every application command boundary, not only user registration. In particular, permission grant, role-permission replacement and access-policy creation still need the same key/fingerprint/replay/conflict contract, atomically coupled to their aggregate and outbox writes.
2. Migration preflight/postflight and backup/restore must be rehearsed on a dedicated staging replica set with a documented recovery point and verified restore. The CI index audit is read-only and does not replace this rehearsal.
3. Additional operational fault tests for network partition/packet loss and process interruption remain distinct from the failpoint, transaction rollback, ambiguous commit acknowledgement and primary step-down coverage already present.

The current CI green result validates the implemented code and tests; it does not close these outstanding application-command and staging-recovery gates. Phase 2 remains open until they are addressed and a final green CI run is obtained.

## Stage 6 — application-command idempotency, migration rehearsal and socket-failure coverage

Implemented and validated on the branch:

- Added a canonical command fingerprint helper. Fingerprints include the command name and normalized request; object key order is stable.
- Added an application-level idempotency read port and MongoDB adapter.
- All currently implemented PCCUsers application commands now require and use idempotency keys:
  - user registration;
  - permission grant to a user;
  - role-permission replacement;
  - access-policy creation.
- For aggregate commands, the idempotency receipt, aggregate snapshot and outbox events are committed in the same MongoDB transaction with primary routing, snapshot read concern and majority write concern.
- Replays return the original result; reuse of a key with a different request returns `PCC_USERS_IDEMPOTENCY_CONFLICT`. Access-policy replay restores the original generated policy identity.
- Concurrent duplicate application commands converge to one aggregate state, one outbox event and one receipt. A losing in-memory aggregate retains its pending event rather than falsely acknowledging it.
- Expired receipts are removed transactionally before a key is reused; the TTL index remains the asynchronous cleanup mechanism.
- The migration script is now dry-run by default. It checks malformed event identities and duplicate aggregate-version keys before writes, normalizes missing/null legacy event types, creates and verifies the replacement indexes before dropping the legacy index, and performs postflight count/index checks.
- Added replica-set integration rehearsals for migration dry-run, successful apply/postflight and duplicate-preflight refusal. The duplicate case proves that no event namespace mutation or replacement index is written before preflight passes.
- Added a guarded `verify:pcc-users-backup-restore` command. It dumps and restores all 11 PCCUsers collections, checks restored document counts and index contracts, and only permits `--drop` against a target database prefixed `pccusers_restore_verify_`.
- Added socket-closure fault injection during outbox insertion. The transaction recovers without duplicate state or events.
- Existing CI also covers transient transaction retry, non-retryable rollback, unknown commit acknowledgement, concurrent first-write/update races, three-member primary step-down/election, fresh-connection recovery, all eight repository adapters, module wiring and schema/index contracts.

Validation:
- CI run `47842909993` on commit `eb9e6d80829c56075cf642ffe21f92564c69fd94` completed successfully.
- 73 tests passed, 0 failed, 0 skipped.
- Full application build and TypeScript type-check passed.
- Read-only persistence index audit passed for all 11 PCCUsers collections.
- Migration dry-run/apply and duplicate-preflight integration tests passed on an isolated CI replica set.
- Socket-closure recovery test passed.
- No production or shared database was accessed.

## Final Phase 2 acceptance boundary

**Implementation and CI acceptance:** passed for the currently implemented PCCUsers persistence and application-command surface.

**Operational staging acceptance:** still open and must not be inferred from CI:

1. Run `pnpm run verify:pcc-users-backup-restore` against a dedicated staging source and an isolated restore target. The target database must use the `pccusers_restore_verify_` prefix, and the MongoDB Database Tools (`mongodump`, `mongorestore`) must be installed. This rehearsal has not yet been executed because no staging source/target connection was configured for this work.
2. Run the migration in dry-run mode against staging, review its preflight output, verify a restorable backup, then apply with explicit operator acknowledgement and verify postflight.
3. Full network partition/packet-loss simulation and production process-kill/deployment rehearsal remain distinct from the tested socket closure, transient error, unknown commit acknowledgement and primary failover cases.
4. No production migration, production backup/restore, authorization cutover or deployment has been performed.

Do not mark Phase 2 operationally closed until the staging backup/restore rehearsal and staging migration verification are recorded. The current green CI proves the isolated implementation and test suite, not production readiness.

## Stage 7 — complete adapter lifecycle and dependency-injection acceptance

This stage closes the remaining adapter-specific CI coverage previously listed as outstanding:

- All eight Mongo aggregate repository adapters now have replica-set integration coverage for save/find round-trip and not-found behavior.
- Duplicate identity creation is rejected for all eight adapters; failed writes retain their pending domain events and do not acknowledge them.
- Optimistic stale-update races are exercised for all eight adapters. The winning update is persisted, the stale update is rejected, and its domain events remain pending.
- The module wiring test now verifies all eight aggregate repository port tokens plus user provisioning and the application command-idempotency repository token.
- The existing mapper, schema/index, migration, transaction failure, socket closure, unknown-commit, primary failover and command idempotency suites remain green.

Validation after Stage 7:
- CI run `47844428063` on commit `d7c83c70a3b3acc79105d480262066a941625f6e` completed successfully.
- 73 tests passed, 0 failed, 0 skipped.
- Full application build and TypeScript type-check passed.
- Read-only index audit passed.
- All eight adapter lifecycle tests and PCCUsers module wiring test passed.

This supersedes the earlier Stage 4 note that adapter-specific duplicate and stale-update coverage remained outstanding. The only remaining Phase 2 acceptance items are the external staging backup/restore and staging migration rehearsal, plus the explicitly separate full network-partition/packet-loss and production process-kill/deployment exercises described above.
