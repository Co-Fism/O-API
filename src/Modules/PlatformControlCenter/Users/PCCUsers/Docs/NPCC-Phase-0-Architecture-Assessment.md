# NPCC Phase 0 — Architecture Assessment

**Branch:** SuperFauther/UPCC-System  
**Baseline HEAD:** c5a83b6987beddbd949b0b783fdded9ec35b965f  
**Assessment date:** 2026-12-07

## 1. Objective

Establish the implementation boundary and safety constraints for the first PCCUsers standard (NPCC), then harden the existing Domain foundation before adding application workflows or persistence adapters.

NPCC is the baseline capability profile of PCCUsers. It is not a separate authorization system and must not create a parallel source of truth beside User.

## 2. Confirmed ownership boundaries

- **User** owns identity/profile, credentials/passwords, login orchestration and continuation, sessions and token lifecycle. **Auth** owns OTP mechanics only (request/issue, delivery, verification and consumption); User decides the lifecycle transition after OTP verification.
- **PCCUsers** owns User account-control status, Role/Level definitions and assignments, Permission/Scope grants, delegated authority, access-change requests and User access-policy evaluation.
- **PCC Installation** owns the active N/B/E standard and capability profile. Tier is installation-level state, never user-level state.
- **SellerApplication** owns seller application, eligibility, approval and application lifecycle; User/PCCUsers govern any resulting User access change through the future User Gateway. PCCUsers governs the access profile after the Seller workflow changes the user's business role.
- **Tag** owns Tag definitions, lifecycle and assignment. PCCUsers may consume trusted Tag-derived attributes through an integration contract; it must not own Tag entities or persistence.
- Domain modules own execution and enforcement of their business operations. PCCUsers evaluates authorization; it does not replace domain business rules.

## 3. NPCC functional boundary

NPCC must include:
- Built-in Role and Level catalogues and their controlled assignments.
- Account control lifecycle with explicit status transitions.
- Baseline Permission catalogue and constrained permission assignment.
- Bounded Access Scope evaluation.
- Authority ceilings and protection against self-escalation.
- Default-deny authorization with explicit-deny precedence.
- Audit-ready domain events and optimistic concurrency contracts.
- Application-level integration with User and Auth through narrow contracts while preserving legacy compatibility until a verified cutover. Auth supplies OTP mechanics; User owns identity and lifecycle orchestration.

NPCC must not enable custom Role/Level creation, advanced policy authoring, advanced delegation, or enterprise approval workflows. Security invariants apply equally to every tier.

## 4. Repository baseline inspected

The branch head was verified as c5a83b6987beddbd949b0b783fdded9ec35b965f. The existing implementation contains:
- A preliminary Domain foundation with aggregate roots, value objects, events, repository ports and domain services.
- A provisioning-only Application service and MongoDB provisioning adapter.
- A registry and event schema for initial provisioning.
- A separated PCC Installation tier profile.
- Six initial Domain tests, not yet demonstrated as passing in this assessment.

The current implementation is a foundation only. It is not a production authorization cutover.

## 5. Findings requiring Domain hardening

### Critical correctness and security findings

1. **Scope containment was too broad.** Any PLATFORM scope matched every requested scope, even when the platform grant named one resource family. This could widen a resource-limited grant. The first Phase 1 change narrows this behavior.
2. **Value-object immutability was incomplete.** Date instances and arrays could be mutated through references despite readonly declarations. AssignmentPeriod, ActorContext and AuthorityCeiling are being hardened.
3. **Aggregate event coverage is incomplete.** Several Role/Level/Policy/Approval mutations do not consistently emit events or advance aggregate versions.
4. **Aggregate snapshots are shallow.** Returning or restoring nested assignment/rule collections can expose mutable internal state.
5. **Authorization integration is not complete.** Existing JWT and Role guards still have legacy consumers. No cutover is safe until consumers are inventoried, migrated and verified.
6. **Provisioning is not aggregate persistence.** Current Mongo adapter persists only initial registry/event records; it is not an implementation of the Domain repository ports.

### Additional correctness gaps

- Role/Level assignment validation must consistently check active definitions, active assignment status and effective time.
- Revocation must validate actor authority, not merely prevent self-targeting.
- Status changes need explicit authority/capability checks and transition-specific controls.
- Approval rejection, expiry and application need complete event and version semantics.
- Policy rules, payloads and nested arrays need defensive copying and validation.
- Permission catalog ownership and lifecycle must be explicit; an assignment cannot rely on an unverified permission code.
- Tenant/resource scope semantics must remain bounded and must not infer ownership without trusted resource attributes.
- Time-dependent decisions should become testable through an injected clock at the Application/domain-service boundary where appropriate.

## 6. Architecture decisions for implementation

1. Keep Domain independent from NestJS, Mongoose, Redis, HTTP, DTOs and framework decorators.
2. Keep persistence adapters in Infrastructure and orchestration in Application.
3. Treat repositories as aggregate persistence ports; use optimistic concurrency (expectedVersion) for aggregate writes.
4. Persist aggregate state and emitted events atomically where the chosen storage mechanism supports it. Do not claim event sourcing merely because domain events exist.
5. Keep User identity and PCC access governance as separate ownership models.
6. Load N/B/E capabilities from PCC Installation through an Application port. Never infer tier from a user or caller-supplied user property.
7. Never cut over legacy JWT role/level claims as an authorization source. JWT establishes identity/session; authorization must be resolved from PCC-owned state.
8. Fail closed when authorization state, policy evaluation or required dependencies are unavailable.
9. Keep Tag integration attribute-based and contract-driven; do not import Tag persistence or entities into PCCUsers Domain.
10. Keep security invariants outside tier feature switches.

## 7. Phase 1 implementation order

1. Harden value objects and scope semantics.
2. Make aggregate state immutable from outside and ensure every state mutation has event/version semantics.
3. Separate Domain types into cohesive files and expose stable barrel exports.
4. Complete NPCC built-in Role/Level/Permission invariants and assignment lifecycle.
5. Complete status lifecycle, actor authority checks and approval safety.
6. Expand deterministic Domain tests for boundary cases and security invariants.

## 8. Phase 0 exit criteria

- [x] Branch and baseline commit verified.
- [x] Existing PCCUsers structure and current implementation boundary inspected.
- [x] User, Auth and legacy authorization consumers identified as migration dependencies.
- [x] Ownership boundaries and NPCC exclusions documented.
- [x] Domain hardening findings documented.
- [ ] Full legacy consumer inventory completed before authorization cutover.
- [ ] All Phase 1 domain invariants covered by automated tests.

Phase 0 is complete as an architecture assessment and implementation plan. The remaining unchecked items are implementation/cutover gates, not blockers to beginning Domain hardening.
