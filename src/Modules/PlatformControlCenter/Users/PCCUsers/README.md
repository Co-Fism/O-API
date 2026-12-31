
# PCCUsers — User Governance Domain

> **Current status (2026-12-31): Phase 4 implementation is merged and CI-accepted; PCCUsers as a whole remains incomplete and not production-accepted.** Phase 4 PR #70 was merged into `SuperFauther/UPCC-System` at `9b11df10f98f95024ef12eb3fc04868d8c287305`. Full CI and PCC Users Domain CI both ran successfully on that merge commit. The pre-merge PCCUsers run on the exact PR head recorded 207/207 domain tests, 0 failed and 0 skipped. This acceptance covers the Phase 4 Role/Level, authority hierarchy, scoped Permission Grant and catalog foundation only. It does not complete the full Permission/Scope decision engine, User Gateway integration, Phase 5 workflows, trusted production bootstrap, legacy migration or operational acceptance. User Gateway is the single external entry point for both User capabilities and authorized PCCUsers capabilities; PCCUsers does not have a separate Gateway. The User module itself is not yet accepted as a stable provider.
>
> Follow [PCC Implementation Roadmap](../../PCC-Implementation-Roadmap.md). Shared Gateway contract primitives and stable User contracts are prerequisites. User Gateway must be implemented as part of the User module; authorized PCCUsers operations are then exposed through that same Gateway. There is no separate PCCUsers Gateway adapter.

PCCUsers is the User-scoped governance domain for account control and User access authorization; it is not a platform-wide or commerce-wide policy engine. See [Auth, User and PCCUsers — Ownership and Transition Contract](./Docs/Auth-User-PCCUsers-Ownership-and-Transition.md) for the approved ownership direction, observed implementation gaps and migration sequence. It is not the identity provider, seller workflow, Tag module, or PCC installation-tier manager.

## Ownership boundaries

- Auth: OTP mechanics only — request/issue, delivery, verification and consumption. Auth must not own User lookup/creation, password/login continuation, PCC provisioning or sessions/JWT.
- User: identity/profile, credentials/password lifecycle, login orchestration and continuation, privileged-login challenges, sessions/JWT/token lifecycle and User-owned account workflows. User uses Auth for OTP mechanics and PCCUsers for access-governance decisions.
- PCCUsers: User-scoped account control status, Role and Level definitions/assignments, Permission references and assignments, access scopes, user groups, delegation, approval requests, access policies and User access authorization evaluation.
- SellerApplication: owns seller-application eligibility, submission, review, approval/rejection, activation workflow and its lifecycle. PCCUsers owns only User access governance; it does not orchestrate SellerApplication or provision Seller access from an approved application. Any future resulting User Role/Level change must cross the official User Gateway and remain subject to User/PCCUsers authorization contracts.
- Tag module: owns Tag definitions, lifecycle and assignment. PCC configures Tag policies and allowed operations; PCCUsers does not define, store or own Tag entities.
- PCC Installation: owns the selected PCC standard tier (N/B/E) and enabled capabilities. The tier is never a user field.
- Domain modules: own business rules and enforcement for their resources. PCC policy does not replace domain execution.

## Domain boundary

The Domain layer is database- and framework-independent. It contains domain primitives, entities/aggregates, enums, value objects, domain exceptions, domain events, repository ports and pure domain services. It must not import NestJS, Mongoose, Redis, HTTP DTOs, controllers, schema classes or infrastructure adapters.

The Domain foundation has its own aggregate/event/value-object primitives. Repository interfaces are ports; concrete persistence implementations live only in Infrastructure. Application services orchestrate use cases through those ports and do not inject database models.

## Core model

- UserAccessProfile: one aggregate per User identity; owns control status and role, level and direct permission assignments.
- RoleDefinition: predefined or custom role definition, including permission composition and protected-role invariants.
- LevelDefinition: predefined or custom level definition, role ownership and rank. Built-in levels are bound to exactly one Role key; legacy unbound custom definitions remain transitional only.
- PermissionDefinition: canonical action/resource permission metadata, risk and delegability.
- AccessPolicy: ordered allow/deny rules, subject selectors, resources, scopes and externally supplied policy attributes.
- DelegationGrant: explicit grantor-to-grantee authority with operation, target class, scope, time window and authority ceiling.
- AccessChangeRequest: sensitive change request with independent approvals and a controlled apply transition.

Tag is intentionally absent from these aggregates. If a policy needs Tag-derived attributes, the Tag module supplies those attributes to the policy evaluation context through an application-level integration contract; PCCUsers does not become the Tag owner.

## Security invariants

1. Every privileged mutation has an authenticated actor context and a bounded authority ceiling.
2. Self-escalation is denied. A user cannot grant themselves a higher Role, Level, Permission, Scope or delegation.
3. Admin appointment and Admin Level management are distinct capabilities and are never inferred from a generic admin permission.
4. An actor cannot grant permissions, ranks or scopes beyond their own delegation ceiling.
5. Protected built-in definitions cannot be modified through ordinary definition-management operations. New built-in Levels must declare their owning Role, and assignment rejects a Role/Level ownership mismatch. Legacy persisted unbound Levels remain readable for migration but fail closed on assignment until corrected.
6. BOT and DEVELOPER are present in the standard catalog but cannot be granted through ordinary Role assignment; they require a trusted provisioning path.
7. NPCC cannot create custom Role or Level definitions. The active PCC installation capability profile enables custom definitions only for BPCC/EPCC.
8. Tag values are not permissions. A Tag affects access only when an explicit policy consumes trusted Tag-module attributes.
9. Missing policy, invalid scope, inactive/locked/suspended account, failed evaluation or unavailable authorization dependencies must fail closed.
10. Sensitive changes may require independent approvals. Requester and target cannot approve their own change.
11. Every persisted aggregate mutation emits versioned domain events. Event payloads must never contain passwords, OTPs, access/refresh tokens or secrets.
12. JWT proves identity/session validity; role/permission claims are compatibility hints only and cannot become the final authorization source after PCC cutover.
13. User/Auth legacy fields and guards remain until all consumers have been migrated and verified; no partial cutover may create two competing sources of truth.

## N/B/E

N/B/E belongs to the PCC installation profile, not to PCCUsers and not to a user. NPCC includes predefined Role/Level management, constrained Permission management and baseline scoped assignments. Custom Role and Level definition is unavailable in NPCC and enabled only by BPCC/EPCC capabilities. Security invariants cannot be disabled by any tier.

## Current implementation boundary

### Implemented and accepted — Phase 4

Phase 4.1–4.4 implementation was validated before merge on PR head `b5e23f04e49ae9c7cfa67c3f428466b678f21fa3`, including 207/207 PCCUsers domain tests (0 failed, 0 skipped) and successful Full CI. The changes were merged as `9b11df10f98f95024ef12eb3fc04868d8c287305`; Full CI and PCC Users Domain CI were then rerun successfully on that actual merge commit (runs [51640226420](https://github.com/Co-Fism/O-API/actions/runs/51640226420) and [51640226417](https://github.com/Co-Fism/O-API/actions/runs/51640226417)). The accepted scope includes the NPCC Role/Level catalog and assignment lifecycle, strict authority hierarchy, atomic scoped Permission Grants, capability-to-Permission mapping, independent Scope Management Authority, canonical NPCC Permission catalog seeding, Mongo persistence/index checks and fail-closed regression coverage.

This is a phase-specific implementation/CI acceptance, not proof that the entire PCCUsers product is complete, stable, Gateway-integrated or production-ready. The User module is itself not yet accepted as a stable provider.

### Still incomplete / not accepted

- Shared Gateway contract primitives and conformance implementation.
- User module stabilization and its mandatory User Gateway.
- Authorized PCCUsers operations exposed through User Gateway, with the correct PCCUsers policy enforcement; no separate PCCUsers Gateway.
- Complete Permission definition/assignment/composition and deterministic policy evaluation semantics.
- Complete Scope hierarchy/containment, precedence and conflict resolution.
- User-group lifecycle and trusted Tag-derived policy attributes.
- End-to-end Delegation and AccessChangeRequest workflows.
- Complete authorized governance API/controller surfaces.
- Complete downstream authorization integration and migration disposition.
- Full required operational, failure-injection, recovery and end-to-end acceptance.

No production cutover, broad authorization enforcement, or production readiness is implied by the presence of the current code.

## Gateway prerequisites and required implementation order

PCCUsers must not be completed by adding direct imports or ad-hoc endpoints around the current partial integration. The User module, User Gateway and PCCUsers are one module-owned unit.

1. Establish shared Gateway contract primitives and conformance rules; these are reusable technical building blocks, not a global router or a separate PCC Gateway.
2. Stabilize User and make Auth OTP-only: User owns identity, credentials/passwords, login continuation, challenges, sessions and JWT/token lifecycle; User uses Auth for OTP mechanics and PCCUsers for access-governance decisions.
3. Implement User Gateway as the mandatory external entry point for User domain operations and authorized PCCUsers operations.
4. Keep PCCUsers-to-User internal integration on explicit, versioned module-internal contracts. Internal calls must not loop through User Gateway.
5. Define and implement the later **PCCUser Gateway Management** stage through User Gateway: PCCUsers policy governs whether a fully approved SellerApplication with explicit applicant consent triggers an authorized automatic Seller Role transition or creates durable eligibility for later authorized action. This is not a separate Gateway and is not implemented yet.
6. Expose external PCCUsers management/query operations only through User Gateway, with PCCUsers-owned authorization, validation, audit/correlation, idempotency, versioning and failure semantics.
7. Complete Permission/Scope semantics, workflows, management operations, downstream integration and acceptance gates.

Other modules that need User-owned data or operations must call User Gateway; they must not access User repositories, database collections or internal services. This applies equally when a consumer needs a PCCUsers operation. The Gateway remains an inbound boundary owned by User and does not become a separate PCC policy engine.

The existing direct Nest/module integrations are transitional implementation slices. They must be assessed and migrated deliberately; they must not be presented as the final external integration boundary. A Gateway is not complete merely because a TypeScript service is exported or a route can call it.

## Shared primitives

Reusable domain infrastructure is hosted under `src/Shared` so other modules can depend on it without importing PCCUsers internals:

- `src/Shared/Domain/DomainCore.ts`: framework-independent `AggregateRoot`, `DomainEvent`, and `ValueObject` primitives.
- `src/Shared/Time/Clock.ts`: `Clock`, `SystemClock`, and `FixedClock` for deterministic time handling.

The former PCCUsers paths remain as compatibility re-exports. PCCUsers-specific exceptions and error reasons remain inside PCCUsers because they are bounded-context concerns, not global contracts.


## NPCC standard Role/Level catalog (Phase 4.1)

The immutable NPCC catalog is declared in `Domain/Catalog/NPCCStandardAccessCatalog.ts`. It preserves the legacy Role keys (`USER`, `CUSTOMER`, `SELLER`, `ADMIN`, `SUPPORT`, `BOT`, `DEVELOPER`) and the currently defined legacy Level values.

Stable PCC identifiers are namespaced (for example `pcc.role.admin` and `pcc.level.admin.owner`). A Level's `roleKey` is part of its identity contract; a Level belonging to Customer cannot be attached to Seller or Admin. Customer and Seller business tiers have no administrative authority rank. Only Admin Levels carry the ordered administrative rank. Domain creation and persistence restore both enforce the canonical ID/key pair, standard Role rank, standard Level rank and Level owner. Standard Roles cannot acquire permissions through a forged persisted snapshot. Seller, BOT and DEVELOPER remain non-assignable even if a caller requests `assignable: true`; malformed canonical snapshots fail closed rather than being normalized into elevated authority.

BOT and DEVELOPER are catalogued as non-assignable through the ordinary access-profile assignment path. A separate trusted provisioning workflow is required. Catalog declaration alone does not provision users, grant permissions, or appoint administrators. Explicit idempotent catalog seeding and drift detection are covered by the Phase 4.1 domain and Mongo integration tests; seeding is never automatic and does not create user assignments. The `NPCCStandardCatalogSeeder` provider is exported for trusted internal bootstrap orchestration. The orchestrator must supply an `ActorContext` established by the platform's authenticated bootstrap/approval boundary; it must not synthesize an owner or derive authority from caller-controlled environment variables. The seeder is deliberately not exposed as an HTTP endpoint and is not invoked automatically at application startup. Its resumable execution can be invoked explicitly after the trusted actor is established.


## NPCC Role/Level assignment lifecycle (Phase 4.2)

The Application layer exposes dedicated command use cases for assigning and revoking a Role and a Role-owned Level. They operate on an existing `UserAccessProfile`; provisioning a profile remains a separate operation.

- Every command requires a trusted `ActorContext`, a target-user scope, a non-self target, a bounded reason, an idempotency key, and the expected aggregate version.
- Role assignment checks the Role definition, active state, assignability, rank ceiling and `mayAssignRoles`. Admin Role appointment additionally requires `mayAppointAdmins`. Seller, BOT and DEVELOPER remain non-assignable through the generic Role command. PCCUsers does not contain a SellerApplication-specific provisioning path; any future Seller access lifecycle must be initiated outside PCCUsers and use the governed User Gateway contract.
- Level assignment requires the corresponding Role assignment to cover the full requested Level period, an active Role and Level definition, matching `roleKey`, rank ceiling and `mayAssignLevels`.
- A Role may have at most one active or scheduled Level over any instant. Moving between Levels requires revoking the current assignment before assigning the next; non-overlapping historical/future periods remain valid.
- Admin Level assignment and revocation both require `mayManageAdminLevels`; this capability is independent from `mayAppointAdmins`.
- Revoking a Role revokes its active/scheduled dependent Levels in the same profile mutation. Revoking a Level checks its owning Role and the Admin-specific authority rule.
- The aggregate profile update, version check, domain outbox events and command idempotency receipt are committed in one MongoDB transaction. Replays return the original committed snapshot; reuse of a key for a different request is rejected.
- Commands use optimistic concurrency. Stale expected versions fail with a conflict; no last-write-wins behavior is permitted.

The command use cases are exported from `PCCUsersModule` for internal application integration. This phase does not expose an unauthenticated or direct HTTP mutation surface and does not replace the legacy User/JWT/guard consumers. Those integrations and migration remain separate acceptance work.


## NPCC authority hierarchy and administrator governance (Phase 4.3)

Every Role/Level assignment or revocation command resolves the target's existing active and scheduled Role/Level definitions before mutating the profile. The canonical Admin identity is bound to `pcc.role.admin` + `admin`; standard Role rank and non-assignability rules are enforced by the Domain both on creation and restore, and Level assignment cannot be used to bypass a Role's trusted-provisioning boundary. The target's highest authority tuple is evaluated against the actor's delegated ceiling. The actor must be strictly higher; equal authority is insufficient. Missing, inactive, or inconsistent target definitions fail closed rather than allowing a mutation against an unverifiable hierarchy.

The hierarchy check applies to Role assignment, Role revocation (including its dependent Levels), Level assignment and Level revocation. Scheduled assignments count as authority, preventing an actor from bypassing the hierarchy by scheduling a future change. Revoked and expired assignments do not contribute to the target's current/future authority.

Administrator lifecycle capabilities remain independent:
- Appointing or removing the Admin Role requires `mayAppointAdmins`.
- Assigning or revoking an Admin Level requires `mayManageAdminLevels`.
- Removing an Admin Role that has active or scheduled Admin Levels also revokes those dependent Levels, so the actor must hold both capabilities.
- A generic `mayRevokeAccess` capability alone cannot remove an administrator appointment.

These checks are domain-enforced and are not bypassable by calling an Application use case directly. They do not introduce self-approval, self-escalation, automatic Admin provisioning, custom NPCC definitions, or any public unauthenticated mutation endpoint. The checks use the existing optimistic concurrency, idempotency, transactional profile/outbox commit and reasoned audit-event mechanisms.


### Permission/Scope grant contract (Phase 4.4 foundation)

A permission is not executable as a standalone code. Every effective grant is an atomic tuple:

- `permissionCode`: the operation being authorized.
- `scope`: the exact resource/tenant/self/owned-resource boundary within which the operation applies.
- `effect`: `ALLOW` or `DENY` (the current Role and direct-assignment paths emit `ALLOW`; richer conflict policy remains Phase 5).
- `source`: `ROLE`, `DIRECT`, `DELEGATION`, `GROUP` or `POLICY`.
- `validity`: the assignment validity window, where applicable.

`RoleDefinition` stores scoped `permissionGrants`; `UserAccessProfile` direct Permission assignments already carry a Scope and are normalized into the same runtime `PermissionGrant` model. `AccessPolicyRule` stores explicit permission/scope pairs. Legacy rules that contain only separate Permission and Scope arrays are retained for audit/read compatibility but restored with no executable grants; they are never expanded into a Cartesian product. `AuthorityCeiling` retains independent rank, capability and scope-management dimensions, while permission delegation is checked against an exact Permission/Scope pair. A code-only legacy list is descriptive compatibility data and never authorizes an operation. Legacy Role documents with unscoped permission codes and legacy AuthorityCeiling snapshots without paired grants remain readable but cannot authorize or delegate those permissions until they are explicitly reissued with scopes.

Role, Direct and AccessPolicy grants use the same permission/scope matching semantics in the evaluator. No Role Permission is implicitly converted to `PLATFORM/*`. Every executable grant Scope must match the exact resource declared by its active Permission Catalog definition; a wildcard resource boundary is not accepted for a permission grant. This is checked when grants are created and again when effective access/ActorContext is resolved. Scope wildcards remain available for non-permission scope-management boundaries, not as a way to widen a resource-specific Permission. `PCCUsersService.getEffectiveAccessProfile` and `PCCActorContextFactory` both resolve and validate the same scoped grant shape against the active Permission catalog.

### Legacy AccessPolicy migration guard

AccessPolicy rules are persisted with typed nested PermissionGrant/Scope subdocuments. A legacy rule containing only detached `permissionCodes` and `scopes` remains readable for audit, but its executable `permissionGrants` collection is empty and the evaluator denies it. New policy creation requires explicit Permission/Scope pairs; the application use case, domain aggregate and Mongo schema all preserve that invariant.

Legacy policies are not automatically expanded into a Cartesian product. Their migration follows the same explicit, reviewed, version-checked grant-pairing process as Role permissions. Until migrated and re-approved, the old rule remains inert even if its status says `ACTIVE`.
### Legacy Role-permission migration guard

Legacy documents are not auto-converted by guessing a Scope from the Permission resource, actor role, or current platform configuration. A non-empty legacy `permissions` array without matching `permissionGrants` is retained as unscoped compatibility data and causes effective-access/ActorContext resolution to fail closed. Before enabling any legacy Role that used these entries:

1. Run a read-only inventory of every affected Role and assigned User.
2. Have the owning domain/governance authority explicitly define the intended Scope for each Permission.
3. Apply an auditable, version-checked migration to scoped grants; never infer `PLATFORM/*`.
4. Verify before/after counts, effective grants and denied legacy records, with a restorable snapshot.

Until that migration is explicitly accepted, affected unscoped grants remain unavailable. This is a deliberate security trade-off, not silent data loss.
This contract is intentionally extensible for Phase 5: additional grant sources, effects, validity constraints, delegation provenance, policy attributes and conflict-resolution rules can be added to the same grant/evaluation model without replacing Role or direct-assignment persistence with a different authorization architecture. Phase 5 remains responsible for advanced scope composition/hierarchy, policy precedence and conflicts, group/delegation lifecycle and the complete reusable decision engine; these are not claimed as completed here.
## PCC integration bridge (Phase 4.4 — scoped authorization foundation; implementation and CI accepted, broader integration still gated)

The integration layer now resolves authorization from PCC state rather than treating legacy User fields or JWT role claims as authority.

### Effective access and authenticated actor authority

- `PCCUsersService.getEffectiveAccessProfile` resolves currently effective Role/Level assignments and the complete set of currently effective, catalog-validated Permission Grants. Its result exposes each Permission with its exact Scope, source and validity; scopes are never detached from the grants they qualify.
- `PCCActorContextFactory` constructs command authority from an active PCC profile, Role/Level definitions, scoped Role Permission Grants, scoped direct Permission assignments and the active Permission catalog. It never widens Role permissions to `PLATFORM/*`. Missing/inactive definitions, legacy unscoped Role permissions, permission catalog drift, inactive accounts, or profile/version inconsistency fail closed.
- Account status changes require the PCC permission `pcc.users.account-status.change` and a matching target-user scope. Status-history reads require `pcc.users.account-status.history.read` and target scope. Legacy User Role/Level and admin-level fields are not used to authorize these commands.
- The previous User-layer behavior that constructed a privileged `ActorContext` directly from the caller ID has been removed.

### Initial USER provisioning

- New passwordless USER registration and credential-based CUSTOMER registration preflight their canonical NPCC Role/Level definitions before consuming an OTP or creating an identity.
- `PCCUsersService.registerNewUser` provisions the registry/profile and assigns only the requested canonical initial Role (`pcc.role.user` or `pcc.role.customer`) through the ordinary Role command with a dedicated, target-scoped internal provisioning actor. CUSTOMER registration also assigns only `pcc.level.customer.new` through the Level command. These actors cannot assign Admin, Seller, Developer, or another user’s Role.
- The User provisioning reconciliation worker retries the same idempotent initial-USER command for records explicitly marked as pending new-user provisioning. It does not infer Roles for legacy inventory records.
- Registration is not accepted until the canonical USER catalog is seeded. Catalog seeding remains explicit and must be completed through the trusted bootstrap process.

### SellerApplication boundary

SellerApplication approval, activation, retry/recovery, and business eligibility are outside PCCUsers. The direct `ProvisionSellerAccessUseCase` bridge, Seller-specific aggregate transition and privileged actor capability have been removed from PCCUsers as part of the SellerApplication module separation. PCCUsers remains responsible for generic User Role/Level/Permission/Scope governance only; it must not receive application IDs, approval evidence, activation state, or SellerApplication-specific actor capabilities.

### Guard modes and remaining migration gates

The HTTP, optional HTTP and WebSocket JWT boundaries recognize `PCC_AUTHORIZATION_MODE`:

- `SHADOW` (default): PCC access is evaluated and attached as `request.user.pccRoles`, `pccLevels` and `pccAuthorizationMode`; the legacy RolesGuard decision remains authoritative for compatibility. PCC resolver errors are not silently ignored.
- `ENFORCE`: JWT and Role guards require the token Role and every route-required Role to exist in the effective PCC profile. A missing profile, unassigned Role, stale claim, malformed definition or unavailable resolver denies the request.

Legacy User Role/Level mutation endpoints remain blocked in `ENFORCE` until each operation is routed through an authenticated PCC ActorContext and its corresponding PCC command. This includes legacy promotion, direct Role changes and direct Level changes. Seller Role remains non-assignable through generic legacy mutation endpoints; SellerApplication-specific provisioning is not a PCCUsers responsibility.

The Customer self-registration transition and full consumer-by-consumer legacy migration remain separate integration work. Existing legacy users must not receive Roles merely because their old User fields or JWT claims contain those values. Inventory and explicit reconciliation are required before broad enforcement.

**Cutover is still staged.** The current integration does not automatically seed the catalog, migrate existing users, or enable `ENFORCE`. Before production cutover, seed and verify the standard catalog, provision the initial Owner through a separately reviewed trusted bootstrap boundary, assign and verify the required permission catalog and scopes, review the legacy inventory, migrate approved records, and test every downstream consumer. No database mutation is performed automatically by this integration bridge.


## Historical integration context — 2026-12-20 (superseded)

The synchronization notes below were written before the Phase 4/SellerApplication separation merge. They are retained only as historical context; their branch/acceptance statements must not be read as current status.

The relevant later source separation and PCCUsers Phase 4 changes were merged through PR #70 into `SuperFauther/UPCC-System` at `9b11df10f98f95024ef12eb3fc04868d8c287305`. Full CI and PCC Users Domain CI were both rerun successfully on that actual merge commit ([Full CI](https://github.com/Co-Fism/O-API/actions/runs/51640226420), [PCCUsers Domain CI](https://github.com/Co-Fism/O-API/actions/runs/51640226417)). Phase 4 implementation/CI acceptance is recorded in the [Phase 4 closure audit](./Docs/NPCC-Phase-4-Closure-Audit.md); this does not establish whole-PCCUsers, User Gateway, production bootstrap or operational acceptance.

### Current integration boundaries

- Address remains independently operable; its future country-policy governance connection to PCC is not implemented.
- Shared Traffic Control remains independently operable; its PCC management/authorization adapter and governed policy-management routes are not implemented as a complete PCC.
- Auth currently exceeds its intended OTP-only boundary and User still contains purpose-specific OTP implementation. Their refactoring and contract migration remain open; see the [Auth/User/PCCUsers ownership contract](./Docs/Auth-User-PCCUsers-Ownership-and-Transition.md).
- SellerApplication has been separated from User and PCCUsers, is absent from the root application composition and remains dormant until User Gateway Management and its own dedicated Gateway/contracts are accepted.
- Broad legacy migration, trusted production bootstrap and production authorization enforcement remain gated.

### Acceptance gates still open

1. Implement and accept shared Gateway contract primitives and User Gateway; no external consumer may bypass it for User/PCCUsers operations.
2. Complete Auth/User ownership refactoring and verify OTP purpose binding, login continuation, credentials, session/token lifecycle and recovery.
3. Define and implement PCCUser Gateway Management with explicit applicant consent, configurable automatic-promotion versus eligibility-only mode, durable idempotency and audit.
4. Implement and accept SellerApplication's own Gateway and formal PCC policy-management surface before enabling the module.
5. Execute local Redis/MongoDB failure-injection checks for HTTP, optional JWT, WebSocket, logout and account reactivation.
6. Run and review the read-only legacy inventory against an isolated replica-set database before any migration design or apply operation.
7. Complete the isolated Staging backup/restore and migration rehearsals required by Phase 2 before production operational acceptance.
8. Seed and verify the NPCC standard catalog and perform the initial Owner bootstrap only through a separately reviewed trusted bootstrap boundary.
9. Keep authorization in staged SHADOW/ENFORCE rollout until downstream consumers, mismatch reports, rollback and recovery behavior have been reviewed.

Phase 5 permission/scope expansion has not started as a complete phase. PCCUsers remains partial and not stable. No production migration, automatic catalog seeding, Owner creation, authorization cutover, or production deployment is authorized by the merge or CI evidence above.

## Phase 4 closure audit

The current phase-by-phase implementation and acceptance assessment is maintained in [NPCC Phase 4 — Closure Audit](./Docs/NPCC-Phase-4-Closure-Audit.md).

The audit separates:
- 4.1–4.3 technical implementation/test completion;
- Phase 4.4 scoped Permission Grant implementation from full ActorContext integration acceptance;
- required CI execution from workflow-level success summaries;
- Phase 4 scope from Phase 5, User Gateway and production bootstrap/cutover work.

Do not mark Phase 4 complete until every unchecked closure gate in the audit has current evidence. A successful CI conclusion with required suites skipped is not a passing Full CI acceptance gate.


## Phase 4.4 hardening — scoped capabilities and Scope Management Authority

The Phase 4.4 integration contract now distinguishes three independent checks:

1. **Capability Permission:** a canonical NPCC Permission code authorizes a specific operation (for example, assigning a Role).
2. **Operation Scope:** the matching Permission Grant must contain the exact target scope for that operation. A capability boolean without the corresponding scoped grant is insufficient.
3. **Scope Management Authority:** authority to manage a resource boundary is sourced only from an explicit resource-family-specific Permission such as `pcc.users.scope.manage.users` or `pcc.users.scope.manage.roles`. An ordinary Permission Grant's execution Scope is never copied into the managed-scope set.

`PCC_USER_CAPABILITY_PERMISSION_MAP` is the canonical mapping between `AuthorityCapabilities` and Permission codes/resource families. `PCCActorContextFactory` derives capability flags from active, catalog-validated Role and direct grants; domain commands check each capability against the target Scope. Legacy unscoped Role permissions, inactive/missing catalog entries, inactive accounts, expired assignments and resource mismatches fail closed.

The NPCC Permission catalog is defined by `NPCC_STANDARD_PERMISSIONS` and seeded only through `NPCCStandardPermissionCatalogSeeder`. The seeder requires a trusted ActorContext with catalog-management capability and explicit Permission-catalog Scope Management Authority; it is idempotent and stops on catalog drift. It never grants any Permission to a Role or User.

Scope-management Permission codes are distinct per resource family. Their delegation is still bounded by the exact Permission/Scope pair and the grantor's existing authority ceiling. The full Scope hierarchy, precedence/conflict engine, group/delegation lifecycle and reusable decision framework remain Phase 5.

## Trusted bootstrap boundary

The first Owner/root-of-trust is not created by normal registration, JWT claims, environment variables or an implicit system ActorContext. The architecture and required verification contract are documented in [NPCC Trusted Bootstrap and Root of Trust](./Docs/NPCC-Trusted-Bootstrap-Root-of-Trust.md).

The Permission catalog seeder is implemented, but the offline signing ceremony, deployment-specific subject verifier, one-time bootstrap receipt/transaction adapter and production rehearsal are separate platform-initialization gates. No production bootstrap or authorization cutover is claimed.
