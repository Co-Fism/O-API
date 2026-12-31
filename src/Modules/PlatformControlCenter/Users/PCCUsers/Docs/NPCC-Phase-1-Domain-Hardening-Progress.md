# NPCC Phase 1 — Domain Foundation Completion

**Branch:** `SuperFauther/UPCC-System`  
**Status:** Domain foundation implementation complete; authorization cutover is explicitly not included.

## Completed domain capabilities

### 1. Access scope and immutable value objects
- PLATFORM, TENANT, RESOURCE, SELF and OWNED_RESOURCES scopes use bounded containment rules; scopes cannot widen across unrelated resource families or tenants.
- Assignment periods, actor timestamps, authority ceilings, aggregate snapshots, policy rules and change payloads use defensive copies or immutable snapshots.
- Invalid, cyclic and non-JSON access-change payloads are rejected.

### 2. Explicit authority and lifecycle invariants
- Mutation capabilities are separate from Role/Level rank and permission ceilings.
- Status changes, Role/Level assignment, permission grant/revocation, definition management, Admin appointment, policy management, delegation, access-change approval and UserGroup management each require their dedicated capabilities and resource-bound scopes.
- Self-escalation and self-approval are rejected.
- Permission assignment is checked against the trusted catalog; unknown, inactive, critical or non-delegable permissions cannot be granted. Policy ALLOW rules require assignable permissions; DENY rules require a known active permission.
- Scheduled assignments, activation, expiry, revocation and approval/rejection transitions are versioned and emit domain events.

### 3. Domain aggregates and repositories
- UserAccessProfile, RoleDefinition, LevelDefinition, PermissionDefinition, UserGroup, DelegationGrant, AccessPolicy and AccessChangeRequest have explicit aggregate lifecycles, snapshots, restoration and optimistic versions.
- UserGroup remains a separate domain concept; it does not take ownership of Tag.
- Repository adapters use optimistic concurrency checks and the shared PCCUsers aggregate committer.

### 4. Transactional event persistence
- Added `MongoPCCUsersAggregateCommitter`; all eight aggregate repositories persist state and pending domain events in the same MongoDB transaction.
- Event sequence must match the expected aggregate version. State changes without corresponding events are rejected.
- In-memory events are acknowledged only after Mongo confirms transaction commit. On rollback or conflict, pending events remain available for retry.
- MongoDB without replica-set/sharded transaction support fails closed; there is no non-transactional fallback.
- User registry provisioning now writes its initial registry record and registration event atomically.
- Event streams are namespaced by aggregate type to prevent collisions between aggregates that happen to share the same identifier.

### 5. Shared domain primitives and deterministic time
- Framework-independent `AggregateRoot`, `DomainEvent` and `ValueObject` live in `src/Shared/Domain`.
- `Clock`, `SystemClock` and `FixedClock` live in `src/Shared/Time`.
- PCCUsers retains compatibility re-exports for the former paths. PCCUsers-specific exceptions remain within its bounded context.
- Time-sensitive assignment and approval operations accept explicit timestamps and use the shared clock for defaults.

## Verification

Latest verified run: **47827279536 — success**.

- PCCUsers domain, security, application and outbox tests: **47 passed, 0 failed, 0 skipped**.
- A real MongoDB replica-set integration test verifies:
  - aggregate state and outbox event commit together;
  - a duplicate event causes transaction rollback of aggregate state;
  - optimistic concurrency conflicts do not append events or clear pending events;
  - User registry provisioning persists its initial record and event atomically.
- Complete TypeScript build and type-check: passed.

## Operational prerequisite

Before deploying this schema change to an existing database, run:

```bash
pnpm run migrate:pcc-users-outbox
```

The command requires `MONGO_URI`, verifies transaction-capable MongoDB topology, labels legacy event records, creates the aggregate-type-scoped unique index, and then removes the former unscoped aggregate/version index. The migration was added and exercised indirectly by the clean-database integration tests, but it has **not** been run against a production or shared environment in this task.

## Explicitly outside this completed Domain foundation

- Legacy User compatibility-field migration, JWT/Role guard replacement and authorization cutover remain separate controlled work; Auth OTP ownership is a separate contract migration. Existing authorization paths have not been switched over.
- Production rollout must wait until the outbox index migration is run and deployment-specific data/backfill checks are completed.
- The grouped Domain source files are retained for now; splitting them into one file per type is a maintainability refactor, not a missing domain invariant or runtime capability.
