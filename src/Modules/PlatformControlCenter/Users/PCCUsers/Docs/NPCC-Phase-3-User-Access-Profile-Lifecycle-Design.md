# PCCUsers Phase 3 — User Access Profile & Lifecycle Design

**Branch:** `SuperFauther/UPCC-System`  
**Status:** Design baseline — implementation must follow the gates below.  
**Scope:** Account-control profile provisioning, status transitions, status history, legacy/new-user lifecycle integration, and enforcement readiness.

## 1. Non-negotiable ownership boundary

- **User/Auth remains the source of truth for identity and authentication:** user identity, credentials, contact verification, password, authentication factors, sessions, and token issuance/revocation.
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
- New profile creation currently defaults to `ACTIVE`. This is unsafe as a universal default because a newly registered User may still be `PENDING` or unverified.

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
1. User/Auth creates the identity and completes the existing registration/verification workflow.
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
- **Not yet complete:** User identity creation and PCC provisioning are still separate commits/stores. A durable cross-module reconciliation path is required for partial failure; this transaction only makes PCC registry/profile/events/receipt atomic.

### Phase 3.2 — Account-control command and history
- Added ChangeUserAccountControlStatusUseCase: trusted ActorContext, bounded reason, canonical idempotency fingerprint, profile existence check, domain transition validation, and optimistic/idempotent aggregate commit.
- Registered the status-change use case in PCCUsersModule.
- Added a bounded, descending-version status-history query port, Mongo read adapter over immutable pcc_user_events, and query use case.
- Registered the history query in PCCUsersModule.
- Added unit coverage for explicit legacy-status mapping, status transition persistence, missing-profile fail-closed behavior, idempotent replay, reason validation, and bounded history pagination.
- Added Mongo Replica Set integration coverage for profile provisioning, idempotent status change, and reading the persisted append-only status history.
- **Not yet complete:** no public controller/API is wired; trusted User-to-PCC authority-context construction is not implemented; legacy User status commands still mutate User.status; activation/lock/suspend commands are not yet bridged to this use case; no auth guard yet enforces PCC status. Do not claim cutover or end-to-end account control.

Verification script now supports the isolated local Phase 3 replica set at 127.0.0.1:27117/pccusers_phase3_test, in addition to the existing local shop_db target.

The two slices are implementation-in-progress, not accepted. Required domain, application, build, Mongo Replica Set, concurrency, and auth-regression checks must pass with zero skipped tests before acceptance.
