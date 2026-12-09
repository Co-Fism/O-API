
# PCCUsers — User Governance Domain

PCCUsers is the control-plane domain for account governance and authorization. It is not the identity provider, seller workflow, Tag module, or PCC installation-tier manager.

## Ownership boundaries

- User/Auth: identity, credentials, authentication, verification, sessions and token lifecycle.
- PCCUsers: account control status, Role and Level definitions/assignments, Permission catalog references and assignments, access scopes, user groups, delegation, approval requests, access policies and authorization evaluation.
- Seller module: seller application, eligibility, approval and seller-role lifecycle. Seller promotion is initiated and completed by the Seller domain; PCCUsers governs the resulting access profile.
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

Implemented: database-independent Domain foundation for core governance aggregates, enums, value objects, domain events, domain exceptions, repository ports and pure authorization/delegation services; Application provisioning service now depends on a repository port; MongoDB provisioning adapter is in Infrastructure; installation tier schema/module is separated from PCCUsers.

Not yet complete: user groups, policy attribute contracts with the Tag module, policy conflict semantics, authorization integration with all existing JWT guards and cross-module consumers, full migration of legacy User role/level/status data, and public API/controller surfaces for governance commands. This is not a completed production authorization rollout.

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
- Role assignment checks the Role definition, active state, assignability, rank ceiling and `mayAssignRoles`. Admin Role appointment additionally requires `mayAppointAdmins`. Seller, BOT and DEVELOPER cannot be assigned through the generic Role command; their trusted lifecycle/provisioning paths remain separate.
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


## PCC integration bridge (Phase 4.4 — staged, not a production cutover)

The first integration slice adds a read-only effective-access resolver to `PCCUsersService`. It resolves only currently effective Role/Level assignments against their persisted definitions, verifies the profile/status projection version, verifies Level ownership, and fails closed on duplicate, missing, inactive or inconsistent definitions. It does not infer assignments from legacy User fields or JWT claims.

The HTTP, optional HTTP and WebSocket JWT boundaries recognize `PCC_AUTHORIZATION_MODE`:

- `SHADOW` (default): PCC access is evaluated and attached as `request.user.pccRoles`, `pccLevels` and `pccAuthorizationMode`; the legacy RolesGuard decision remains authoritative for compatibility. PCC resolver errors are not silently ignored.
- `ENFORCE`: JWT and Role guards require the token Role and every route-required Role to exist in the effective PCC profile. A missing profile, unassigned Role, stale claim, malformed definition or unavailable resolver denies the request. This mode is not safe to enable until the reviewed legacy inventory has been migrated and all downstream services stop making independent decisions from legacy User fields.

New account registration and legacy User Role/Level mutation endpoints (`register`, OTP registration, `registerCustomer`, `promoteUser`, `changeUserRole`, `changeUserLevel`) are deliberately paused with a service-unavailable response in `ENFORCE` mode until trusted initial USER-role provisioning and real authenticated PCC `ActorContext` command paths are connected. This prevents a second source of truth from being mutated after cutover. Seller activation recovery checks the PCC SELLER assignment in `ENFORCE` mode; in `SHADOW` it retains the existing legacy compatibility check. The activation command itself is paused before changing the Seller Application state in `ENFORCE` mode until its trusted PCC SELLER provisioning command is connected.

Account status already flows through PCC's status command and the legacy User status is only a compatibility projection. However, the current User-facing status-management authorization still needs to be replaced with a PCC-derived actor authority as part of the wider Permission/Scope and security integration work.

**Cutover is intentionally gated.** The current integration bridge does not automatically seed the standard catalog, create Role/Level assignments for existing users, or migrate legacy Role/Level data. The read-only inventory/classifier must be run against the intended database, reviewed, and reconciled with explicit trusted provisioning before `PCC_AUTHORIZATION_MODE=ENFORCE` is enabled. Never enable enforcement on an empty/unseeded catalog or before the Seller trusted-provisioning command is connected. No database mutation is performed by this bridge.
