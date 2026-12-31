# PCCUsers Phase 3 — User Access Profile & Lifecycle Design

**Branch:** `SuperFauther/UPCC-System`  
**Status:** Design baseline — implementation must follow the gates below.  
**Scope:** Account-control profile provisioning, status transitions, status history, legacy/new-user lifecycle integration, and enforcement readiness.

> **Ownership terminology update (2026-12-31):** Any historical reference below to `User/Auth` or to tokens issued by Auth describes the transitional code observed when this phase was documented. It is not the approved target boundary. The current target is explicit: Auth owns OTP mechanics only; User owns identity, credentials, login continuation, sessions and JWT/token lifecycle. See [Auth, User and PCCUsers — Ownership and Transition Contract](./Auth-User-PCCUsers-Ownership-and-Transition.md).

## 1. Non-negotiable ownership boundary

- **User remains the source of truth for identity and its authentication lifecycle:** identity/profile, credentials/passwords, login orchestration and continuation, sessions, and token issuance/revocation. **Auth owns OTP mechanics only**; User owns the workflow and decides the next transition after OTP verification.
- **PCCUsers is the sole source of truth for account-control status:** whether the identity may access protected platform capabilities, and under what account-control restrictions.
- The relationship is the immutable User ID. Do not copy identity/contact/credential data into PCCUsers.
- Legacy User fields such as `User.status` remain compatibility data during migration only. They must not become a second independently mutable authority after cutover.
- Role/Level migration and authorization cutover are separate controlled work. Phase 3 must not silently migrate or reinterpret legacy Role/Level fields.

## 2. Existing-state findings to preserve

The current branch already contains:
- `UserAccessProfile` aggregate with `AccountControlStatus`, role/level/permission assignments, optimistic versioning, and a `changeStatus` operation requiring `mayChangeAccountStatus`, target scope, a reason, and non-self mutation.
- Status-change domain event `AccountControlStatusChangedEvent`, persisted through the aggregate outbox.
- `PCCUserAccessProfileSchema` with one unique profile per `userId`.
- Account-control statuses: `ACTIVE`, `LOCKED`, `SUSPENDED`, `RESTRICTED`, `DISABLED`, `DELETION_PENDING`, `DELETED`.
- A transition matrix in the aggregate. `DELETED` is terminal; restoration is not permitted from it.
- Existing User module still owns a separate legacy `UserStatus` enum (`ACTIVE`, `BLOCKED`, `DELETED`, `INACTIVE`, `SUSPENDED`, `PENDING`) and currently exposes legacy status endpoints that mutate that field and revoke Redis sessions.
- New profile creation requires an explicit `AccountControlStatus`; there is no implicit `ACTIVE` default. User must supply a reviewed lifecycle mapping.

These are not equivalent status models. Never cast one enum to the other or assume same-name values have identical semantics.

## 3. Account-control semantics

| PCC status | Access meaning | Recovery |
|---|---|---|
| `ACTIVE` | Eligible for normal authorization; roles/scopes still apply | From permitted non-terminal states |
| `LOCKED` | Deny protected access pending security/admin resolution | Explicit authorized unlock to ACTIVE or escalation |
| `SUSPENDED` | Deny protected access for a time/administrative hold | Explicit authorized restoration |
| `RESTRICTED` | Only explicitly allowed low-risk capabilities may be available; default deny everything else | Explicit authorized restoration |
| `DISABLED` | Deny protected access; account administratively inactive | Explicit authorized reactivation |
| `DELETION_PENDING` | Deny normal access; only narrowly scoped deletion/recovery operations | Cancel to DISABLED or finalize deletion |
| `DELETED` | Terminal tombstone; deny all access and prohibit reactivation | No restoration |

Status is not a Role, Level, Permission, or authentication state. `ACTIVE` does not grant any permission. `RESTRICTED` must not mean a generic allow-list bypass; only explicitly declared, low-risk capabilities can pass.

## 4. Provisioning and legacy reconciliation

### New users
1. User creates the identity and orchestrates the registration workflow; Auth supplies OTP mechanics and verification results where required.
2. PCCUsers provisions exactly one profile using the stable User ID and an explicit initial control status.
3. Initial status must be derived by a reviewed policy from the actual User lifecycle state; it must never default every new identity to ACTIVE.
4. If identity creation and profile provisioning cannot be committed atomically, use a durable provisioning state/outbox and idempotent retry/reconciliation. Do not leave an identity silently ungoverned.
5. A missing profile is not equivalent to ACTIVE. Authorization must fail closed for missing profiles once enforcement is enabled.

### Existing users
1. Inventory all legacy User records and status values before writing any profile.
2. Produce a read-only mapping report with counts, unmapped values, and conflicts.
3. Proposed mapping (must be validated against actual registration and seller workflows before apply):
   - legacy `ACTIVE` -> PCC `ACTIVE`
   - legacy `BLOCKED` -> PCC `LOCKED`
   - legacy `SUSPENDED` -> PCC `SUSPENDED`
   - legacy `INACTIVE` -> PCC `DISABLED`
   - legacy `PENDING` -> PCC `DISABLED` (fail closed until existing verification/activation state is confirmed)
   - legacy `DELETED` -> PCC `DELETED` tombstone
4. Migration must be dry-run by default, idempotent, resumable, version-aware, and must never overwrite an existing PCC profile without explicit conflict handling.
5. Do not infer activation from missing/empty legacy status or from successful login history.

## 5. Status change command contract

Every mutation must carry:
- target User ID;
- authenticated actor ID and trusted authority context (never accepted from request body);
- requested next status;
- non-empty bounded reason;
- idempotency key and canonical command fingerprint;
- expected aggregate version;
- correlation/causation metadata where available.

The aggregate remains the final authority for legal transitions and actor/target scope. Application orchestration must additionally validate actor authority from trusted server-side context, never from client claims alone.

Repeated identical idempotent commands return the original result. Reusing the same key with a different target/status/reason/actor/version is rejected. Concurrent updates must yield one winner using optimistic versioning.

## 6. Status history and audit

- The append-only domain event stream is the authoritative transition history; each transition records target, previous status, next status, actor, reason, aggregate version, event identity, and timestamp.
- Never update/delete historical status events as part of ordinary profile mutation.
- Do not put credentials, OTPs, access/refresh tokens, contact details, secrets, or raw authentication payloads in event data.
- Any human-readable history API must be derived from persisted events, paginated, scope-checked, and redact fields not visible to the requesting actor.
- If the event stream is unavailable or transaction commit is uncertain, do not report the status mutation as successful.

## 7. Authorization and session enforcement

- A valid JWT proves identity/session authenticity; it does not override PCC account-control status.
- Before a request reaches protected business logic, the enforcement boundary must obtain a trustworthy current control decision. Missing profile, unavailable PCC dependency, invalid status, or evaluation error => deny protected access.
- `ACTIVE` proceeds to the remaining authorization checks; `RESTRICTED` requires an explicit operation-level allow-list; all other statuses deny protected access.
- Session revocation is a security side effect, not the source of truth. It must be reliably triggered from the committed status event and be idempotent/retryable.
- Do not rely solely on asynchronous Redis revocation for immediate blocking. The authorization boundary must reject non-active profiles even if an old JWT/session remains cryptographically valid.
- Avoid an unbounded database read on every request: any cache must have explicit maximum staleness, invalidation/version fencing, and fail-closed behavior on cache/dependency failure. No cache TTL or grace window may be invented during implementation without an explicit security decision.
- Do not perform a dual-write to User.status and PCC status without a single transaction/consistency design. No best-effort second write may be treated as success.

## 8. Required implementation slices

1. **Domain hardening:** explicit initial status; complete transition matrix tests; no terminal resurrection; status-aware authorization decision; immutable status-history event contract.
2. **Application ports/use cases:** provision profile, retrieve control profile, change status, read history; trusted actor context; idempotency and expected-version semantics.
3. **Mongo persistence:** repository and event history queries; unique profile invariant; transactionally commit profile + outbox; index audit and duplicate/missing profile detection.
4. **User lifecycle integration:** connect new identity creation/verification and existing User workflows through a durable, idempotent application boundary. Preserve current login and credential behavior.
5. **Legacy inventory/migration:** read-only inventory first, then reviewed dry-run and explicit apply gate. No production migration in this phase without backup and an accepted mapping report.
6. **Enforcement integration:** add a PCC-aware authorization boundary in shadow/observe mode first, compare decisions with current guards, then controlled enforcement after mismatch and fail-closed tests pass.
7. **Security and failure tests:** missing profile, stale version, duplicate command, concurrent status changes, outbox rollback, unknown commit, Redis outage, Mongo outage, cache staleness/invalidation, old JWT after suspension, actor spoofing, self-change, cross-scope actor, and terminal deletion.

## 9. Acceptance gates

Phase 3 is not complete until:
- New and legacy user provisioning paths create/reconcile exactly one profile without accidental ACTIVE defaults.
- All status transitions and illegal transitions are tested, including terminal deletion.
- Status history is durable, append-only, correctly attributed, and retrievable under scope controls.
- Idempotency, optimistic concurrency, transaction rollback, and recovery are proven against a real MongoDB replica set.
- Existing login, OTP, password setup/reset, seller activation, and session flows remain green.
- Old tokens cannot access protected operations after a committed suspension/block, even if Redis revocation is delayed or unavailable.
- Missing profile/PCC outage fail closed at the enforcement boundary.
- Migration dry-run is read-only and reports every unresolved legacy state; no unreviewed mass activation.
- CI completes with zero failed and zero skipped tests for all Phase 3 required suites.

## 10. Explicit non-goals

- Replacing the identity provider, password/OTP, JWT issuance, or User profile storage.
- Migrating legacy Role/Level ownership or all module-specific role checks.
- Enabling arbitrary custom Role/Level/Permission management.
- Production cutover before shadow comparison, backup verification, and rollback planning.
- Claiming exactly-once event delivery; consumers must be idempotent.


## 12. Implementation progress — 2026-12-09

For execution tracking, the existing Phase 3 scope is split into two parallel-compatible slices:

### Phase 3.1 — Access profile foundation
- Existing UserAccessProfile aggregate, transition matrix, actor/scope checks, domain event, Mongo schema, optimistic repository, and transactional outbox are reused.
- Profile creation now requires an explicit AccountControlStatus; there is no implicit ACTIVE default.
- Existing domain and integration fixtures declare their initial status explicitly.
- UserService registration and AuthService OTP registration both pass an explicit initial PCC status. The compatibility mapper lives at the User Application boundary; the User Domain remains independent of PCCUsers.
- The provisioning transaction creates the PCC registry, access profile, profile-created event, registration event, and idempotency receipt on one Mongo connection; it never overwrites an existing access profile.
- The current User-to-PCC initial mapping is explicit and fail-closed: ACTIVE→ACTIVE, BLOCKED→LOCKED, SUSPENDED→SUSPENDED, INACTIVE→DISABLED, PENDING→DISABLED, DELETED→DELETED. These mappings are not enum casts.
- User identity creation and PCC provisioning remain separate commits, but the User identity upsert now writes a durable `PENDING` provisioning marker in the same Mongo operation. A scheduled reconciliation worker claims pending records with expiring leases, retries with bounded exponential backoff, and invokes the idempotent PCC registration command. Completion is marked only after the PCC registry/profile/event/receipt transaction succeeds. A crash or PCC outage therefore leaves a recoverable record rather than a silently ungoverned identity. New-user password/OTP issuance is denied until PCC profile readiness and ACTIVE status are confirmed.

### Phase 3.2 — Account-control command and history
- Added ChangeUserAccountControlStatusUseCase: trusted ActorContext, bounded reason, canonical idempotency fingerprint, profile existence check, domain transition validation, and optimistic/idempotent aggregate commit.
- Registered the status-change use case in PCCUsersModule.
- Added a bounded, descending-version status-history query port, Mongo read adapter over immutable pcc_user_events, and query use case.
- Registered the history query in PCCUsersModule.
- Added unit coverage for explicit legacy-status mapping, status transition persistence, missing-profile fail-closed behavior, idempotent replay, reason validation, and bounded history pagination.
- Added Mongo Replica Set integration coverage for profile provisioning, idempotent status change, and reading the persisted append-only status history.
- The existing User status endpoint and block/unblock wrappers now route through the PCC status use case. Trusted actor authority is built server-side from the persisted actor role/admin level; only Developer, OWNER, and HIGH_ACCESS administrators are admitted, and self-change is denied. User.status is updated afterward as a compatibility projection, never as the authority.
- Added a protected, bounded status-history endpoint backed by immutable PCC outbox events.
- JwtAuthGuard and WsJwtGuard now check the PCC account-control profile on every protected HTTP/WebSocket request. OptionalJwtAuthGuard never attaches a blocked or ungoverned identity; a PCC outage with a supplied valid token returns unavailable rather than silently downgrading to anonymous. Missing/malformed profile or PCC dependency outage denies protected access; only ACTIVE is currently admitted. RESTRICTED is intentionally denied until a separately reviewed low-risk operation allow-list is implemented. A valid JWT or Redis session cannot override PCC status.
- Reactivation revokes existing sessions before making the PCC profile ACTIVE. For non-active transitions, PCC status commits before best-effort Redis revocation, so immediate request enforcement does not depend on Redis availability. A later reactivation is blocked if revocation cannot be completed.
- **Still not complete:** read-only legacy inventory and reviewed migration are outstanding; authorization shadow comparison and full legacy Role/Level migration remain out of scope. Do not claim production migration or full NPCC acceptance.

Verification script now supports the isolated local Phase 3 replica set at 127.0.0.1:27117/pccusers_phase3_test, in addition to the existing local shop_db target.

The two slices are implementation-in-progress, not accepted. Required domain, application, build, Mongo Replica Set, concurrency, and auth-regression checks must pass with zero skipped tests before acceptance.


## 13. Implementation update — durable recovery and enforcement

The following implementation is now present on `SuperFauther/UPCC-System`:

- User persistence stores `pccProvisioningState`, the immutable initial User lifecycle status, attempt count, retry time, lease ID/expiry, and a sanitized last error code. The marker is initialized with the same Mongo upsert that creates the identity. Dedicated compound indexes support pending-work and expired-lease scans.
- `PCCUserProvisioningReconciliationService` runs through Nest scheduling, claims work atomically, uses 60-second leases, and retries with exponential backoff capped at 15 minutes. It does not persist raw exception messages or credentials.
- The worker and synchronous registration paths share the PCC registration idempotency contract. A profile is checked independently of its registry record; registry-without-profile is treated as an integrity failure and never as ready.
- Password login and OTP verification require a PCC profile and ACTIVE control status before issuing credentials. Protected HTTP requests independently re-check PCC status at the JWT guard boundary.
- User status changes use the PCC use case and its optimistic version/idempotency checks. The legacy User status field is only a compatibility projection after the PCC commit.
- Status history is exposed through `GET /users/admin/:id/status-history`, with bounded pagination and authority checks.

**Verification status:** implementation is pushed, but the CI runs for the latest changes must finish successfully and the local Mongo Replica Set failure/recovery tests must be executed before these changes are accepted. No production migration has been run.


## 14. Phase 3.3 — Legacy User inventory (started; read-only)

### User-module review findings

The current User module still stores the legacy `User.status` enum (`ACTIVE`, `BLOCKED`, `DELETED`, `INACTIVE`, `SUSPENDED`, `PENDING`) in the `users` collection. The current branch already routes the administrative status-change service through PCCUsers and then updates the legacy field as a compatibility projection. This does not prove that every lifecycle writer or historical record is reconciled.

The review must keep these paths distinct:

- Ordinary User registration and customer registration.
- Password login and the OTP challenge/verification registration path.
- Existing-user OTP login/backfill.
- PCC provisioning reconciliation worker and its durable User-side marker.
- Admin status changes, block/unblock wrappers, and compatibility projection.
- Seller Application submission, approval, activation-in-progress, completion, rejection, expiry, cancellation, and recovery.

Seller Application states are a separate state machine. In particular, `APPROVED_ACTIVATION_PENDING` and `ACTIVATION_IN_PROGRESS` must not be interpreted as legacy User statuses or directly mapped to PCC account-control states. Seller activation must preserve its existing credential and session lifecycle.

### Read-only inventory implementation

Added `scripts/pcc-users-legacy-inventory.mjs` and command `pnpm run inventory:pcc-users-legacy`.

The inventory:
- Requires a local MongoDB URI by default; remote access requires the explicit `PCC_USERS_INVENTORY_ALLOW_REMOTE=1` opt-in.
- Requires the four expected collections to exist; a missing collection is an error, not an empty result.
- Requires a healthy replica-set PRIMARY and runs its reads in a snapshot transaction.
- Reads User status/provisioning metadata, PCC access profiles, PCC registry records, and Seller Application lifecycle states.
- Reports missing/duplicate profile and registry assignments, orphan PCC/Seller Application records, malformed control references, provisioning marker inconsistencies, expired provisioning leases, unmapped statuses, and legacy-to-PCC status mismatches.
- Reports legacy User role/level distributions and Seller Application lifecycle/current-state distributions as separate inventory dimensions; it does not migrate Role/Level ownership.
- Emits a read-only migration classification: already governed, eligible-by-status candidates, deferred durable provisioning, and every partial/duplicate/unknown/mismatched blocker.
- Defers PENDING/PROCESSING records to the existing lease-based reconciler, never overwrites an existing profile, and blocks READY-without-control-records.
- Prints aggregate counts only. It does not print user IDs, names, email addresses, phone numbers, passwords, tokens, document metadata, or other personal data.
- Contains no insert, update, replace, delete, or migration operation. This classification is not an apply-capable migration command.

The status mapping in the report is comparison-only: `ACTIVE→ACTIVE`, `BLOCKED→LOCKED`, `SUSPENDED→SUSPENDED`, `INACTIVE→DISABLED`, `PENDING→DISABLED`, `DELETED→DELETED`. It does not authorize applying that mapping to existing users. Seller Application states are reported separately.

Added unit tests for explicit mapping, unknown-state handling, privacy projection, immutable User ID joins, and the migration decision matrix. Added a real MongoDB Replica Set integration test using a uniquely named isolated database; it verifies snapshot reporting, orphan/duplicate detection, Seller lifecycle separation, candidate/blocker classification, and unchanged source collection counts. Both suites are wired into `test:pcc-users-domain`.

### Phase 3.3 gates still open

1. Run the new unit tests and TypeScript build with no skips.
2. Run the inventory against the isolated local Phase 3 replica set first.
3. Review the report and confirm collection/index integrity before inspecting the main local database.
4. Inspect all remaining User/Seller lifecycle write paths against the observed data.
5. Review the report's read-only migration classification and legacy-to-PCC status comparison. A separate apply-capable migration remains gated on that review and verified backup.

**No legacy User record has been changed or migrated by Phase 3.3.** No profile was backfilled, no status was activated, and no production cutover is authorized by this implementation.


### Additional User-module hardening from Phase 3.3 review

The source review found two legacy behaviors that would undermine an inventory-first cutover. They have been corrected on this branch:

- Existing-user OTP verification and password login no longer create missing PCC registry/profile records from legacy `User.status`. They now require an existing registry, access profile, and ACTIVE PCC control status. Missing governance fails closed. New identity registration still provisions PCC through the existing durable/idempotent path.
- Password setup no longer uses the legacy `User.status` as a second authorization authority; protected routes rely on the PCC-aware JWT boundary.
- Seller Application reviewer authorization, reviewer assignment, and eligible-reviewer listing now use PCC registry + access-profile existence + ACTIVE PCC status. User remains the source for identity, role, and admin level; it is no longer the source for reviewer account-control status.
- Generic `UserRepositoryImpl.save()` now writes legacy status only on initial insert. For existing identities it omits `status` from the generic update. The only remaining repository write for an existing legacy status is the compare-and-set `projectLegacyStatus()` compatibility projection, invoked after the PCC status command commits.
- Removed unused repository ports/implementations for direct legacy status save, soft-delete, and hard-delete. Deletion lifecycle must be implemented through a governed PCC command and tombstone policy rather than an uncoordinated User collection mutation.
- Added regression tests proving missing legacy PCC governance is not silently provisioned by password/OTP login and Seller reviewer eligibility is decided by PCC rather than legacy User status.

These changes intentionally mean an existing account with no PCC registry/profile cannot sign in until its governance record is created through the reviewed migration/provisioning process. This is a fail-closed consequence, not a data-loss operation.


### Phase 3.3 execution boundary — readiness without forced migration

- Legacy migration readiness is a read-only assessment capability, not a requirement to migrate every environment. Development databases with disposable or non-commercial data may remain unmigrated; no migration is run as part of build, test, startup, or inventory.
- The inventory command is diagnostic only. It has no apply mode and cannot create, update, replace, or delete User/PCC records. Its migration plan contains aggregate classifications only; `automaticApplyAllowed` remains `false`.
- Before any future customer-data migration is designed, the operator must review the inventory, verify a recoverable backup, approve the mapping and conflict policy, and use the same idempotent PCC provisioning contract. A registry orphan or any partial/duplicate/unknown/initial-status-drift record remains a blocker for that specific record; it does not force cleanup of a development database.
- The inventory classifier receives the immutable `pccProvisioningInitialUserStatus` projection and blocks a candidate when it differs from the current legacy `User.status`. The report regression suite verifies this at the full report boundary, not only in the isolated classifier unit.
- Seller Application lifecycle remains independent of account-control migration. Existing-user authentication and reviewer authorization must never recreate missing PCC governance from legacy User status; missing governance is denied until an explicitly reviewed provisioning path creates it.
- No migration is run against `shop_db` by this phase. The local development database is not required to be empty, normalized, or migrated for further PCCUsers development.


## 15. Phase 3.4 — Authorization and Session Enforcement (implementation in progress)

### Existing implementation retained

The branch already had PCC account-status checks in the HTTP JWT, Optional JWT, and WebSocket guards. Phase 3.4 extends these paths rather than replacing them:

- JWT signature/expiry and Redis token revocation remain mandatory session checks.
- PCCUsers remains the authoritative source for current account-control status.
- The profile lookup is primary-read-only and now has a bounded MongoDB query execution time.
- Missing profiles and every non-ACTIVE account-control status are denied. A PCC/MongoDB lookup failure is a service failure, never an authorization success.
- Optional authentication may leave a blocked, stale, malformed, or invalid identity unattached for genuinely public routes; Redis/PCC infrastructure failures are not downgraded to anonymous authentication.

### Durable PCC profile-version fence

Every access token issued by User/Auth, including the Seller Application activation token, now includes `pccVer`, the current PCC access-profile aggregate version. HTTP and WebSocket guards require this claim and compare it with the freshly loaded profile version on every authenticated request. Optional JWT only attaches the identity when the versions match.

This makes a token issued before an account-control change stale even after the account is reactivated. It also invalidates tokens after a PCC access-profile mutation without trusting mutable role/status claims inside the JWT. JWTs issued before this claim was introduced are intentionally rejected and require a fresh sign-in after deployment; there is no silent legacy-token compatibility bypass.

### Redis and MongoDB failure behavior

- Session/revocation commands use a dedicated `AUTH_SESSION_REDIS_CLIENT`, not the general-purpose Redis client.
- The dedicated client disables the offline command queue and automatic replay of unfulfilled commands, limits retries, and applies bounded connect/command timeouts.
- Redis errors for token validation, token revocation, version reads, and session challenge cleanup are surfaced as service-unavailable failures. Guards must not accept a token when Redis cannot confirm its session state.
- A missing Redis user-version key is never interpreted as version zero. New session issuance creates a cryptographically random non-zero epoch with an atomic `SET NX`; all-session revocation also seeds a random epoch atomically if the key is absent. If Redis loses the key, the next issuance or revocation creates a different epoch so previously issued tokens cannot become valid again. Guards reject a missing or malformed version key.
- PCC account-control reads target MongoDB PRIMARY and use a 3-second query execution bound. The application MongoDB connection retains its configured server-selection timeout (5 seconds by default). A failed or timed-out PCC read is mapped to HTTP/WebSocket service-unavailable behavior; no stale JWT claim is used as a fallback.

### Phase 3.4 verification gates

The existing `tests/pcc-users-jwt-enforcement.test.mjs` suite has been extended for stale PCC versions, missing version claims, Redis command failures, and PCC failures across the guard types. These changes are not accepted until all of the following are verified locally and in CI with no skipped tests:

1. `pnpm run test:pcc-users-domain`
2. `pnpm run build`
3. Redis stopped/unreachable during HTTP, Optional JWT, WebSocket, logout, and account reactivation paths; protected access must fail closed within the configured timeout.
4. MongoDB stopped/unreachable during HTTP and WebSocket authorization; protected access must return service unavailable and must never fall back to JWT role/status claims.
5. Suspend an account while retaining its old JWT, verify immediate denial, reactivate it, and verify that the pre-suspension JWT remains invalid while a newly issued JWT works.
6. Verify public routes without credentials still work and that Optional JWT never attaches a stale or ungoverned identity.

**Implementation status:** code and regression tests have been added to the feature branch. Build, full test, and real Redis/MongoDB fault-injection results are still pending. This is not a production-readiness declaration or a production cutover.
