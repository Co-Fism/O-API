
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

Not yet complete: persistence adapters for every aggregate/repository, comprehensive role/level/permission lifecycle operations, user groups, policy attribute contracts with Tag module, policy conflict semantics, authorization integration with existing JWT guards and cross-module consumers, full migration of legacy User role/level/status data, and automated domain/application/integration tests. This is a domain foundation, not a completed production authorization rollout.

## Shared primitives

Reusable domain infrastructure is hosted under `src/Shared` so other modules can depend on it without importing PCCUsers internals:

- `src/Shared/Domain/DomainCore.ts`: framework-independent `AggregateRoot`, `DomainEvent`, and `ValueObject` primitives.
- `src/Shared/Time/Clock.ts`: `Clock`, `SystemClock`, and `FixedClock` for deterministic time handling.

The former PCCUsers paths remain as compatibility re-exports. PCCUsers-specific exceptions and error reasons remain inside PCCUsers because they are bounded-context concerns, not global contracts.


## NPCC standard Role/Level catalog (Phase 4.1)

The immutable NPCC catalog is declared in `Domain/Catalog/NPCCStandardAccessCatalog.ts`. It preserves the legacy Role keys (`USER`, `CUSTOMER`, `SELLER`, `ADMIN`, `SUPPORT`, `BOT`, `DEVELOPER`) and the currently defined legacy Level values.

Stable PCC identifiers are namespaced (for example `pcc.role.admin` and `pcc.level.admin.owner`). A Level's `roleKey` is part of its identity contract; a Level belonging to Customer cannot be attached to Seller or Admin. Customer and Seller business tiers have no administrative authority rank. Only Admin Levels carry the ordered administrative rank.

BOT and DEVELOPER are catalogued as non-assignable through the ordinary access-profile assignment path. A separate trusted provisioning workflow is required. Catalog declaration alone does not provision users, grant permissions, appoint administrators, or imply production readiness. Safe idempotent catalog seeding and drift detection remain part of the Phase 4.1 acceptance work.
