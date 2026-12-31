# PCC Implementation Roadmap

> **Status: planning baseline — not an implementation claim.**
>
> This roadmap records the agreed dependency order for building O-API PCC and its supporting modules. It is intentionally evolutionary: stages may be refined after architecture review, repository evidence, and explicit decisions. A documented capability is not considered implemented until its code, contracts, tests, integrations, and acceptance evidence exist.

## 1. Purpose and governing architecture

PCC is a family of independently owned governance capabilities, not one monolithic module or shared domain-policy engine.

Use these documents together:

- [PCC Architecture & Governance Model](./PCC-Architecture-and-Governance-Model.md) — authoritative ownership, security, Gateway, Central PCC, O-CMC and O-PaaP architecture.
- [PCC standard overview](./PCC.md) — standard and N/B/E levels.
- [PCC capability catalogue](./PCC-Roadmap.md) — intended capability families; not the implementation sequence.
- [PCCUsers](./Users/PCCUsers/README.md) — User-specific PCC boundary and current partial implementation.
- [Auth, User and PCCUsers ownership contract](./Users/PCCUsers/Docs/Auth-User-PCCUsers-Ownership-and-Transition.md) — approved target ownership, current code divergence and migration sequence.
- [Traffic Control integration boundary](./TrafficControl/README.md) — future PCC adapter boundary.

The four O-API pillars remain equally foundational: security, configurability/customization, AI, and modularity. AI is optional to core execution. PCC policy ownership must remain with the relevant bounded domain. Central PCC governs module lifecycle and relationships; it does not absorb specialized policy ownership.

## 2. Current repository reality (2026-12-31)

The following baseline was refreshed against `SuperFauther/UPCC-System` at merge commit `9b11df10f98f95024ef12eb3fc04868d8c287305`. Phase 4 is merged and both Full CI and PCCUsers Domain CI passed on that merge commit. This does not imply whole-PCCUsers or production acceptance; refresh this inventory before each implementation stage.

| Area | Evidence in the current tree | Correct status |
|---|---|---|
| PCCUsers | Has Domain, Application, Infrastructure and Nest module code, plus lifecycle/auth integration slices and documentation. | **Partially implemented and incomplete.** It is the only specialized PCC with an implementation codebase at this point. It is not stable, complete, Gateway-integrated end-to-end, or production-accepted. |
| Other specialized PCCs | Some documentation and reserved folders exist, including the Traffic Control integration boundary. | **Not implemented as PCC modules.** A folder, README, policy contract or architecture proposal is not an executable PCC. |
| Central PCC | Architecture and governance documentation exists. | **Architecture/design only.** Do not describe it as an implemented control plane. |
| PCC-GMCPDE | Architecture and ownership are documented. | **Architecture/design only.** O-GMCPDE and its dedicated PCC are not accepted as implemented capabilities. |
| PCCCommerce | Organizational grouping and ownership boundaries are documented. | **Not an implemented shared PCC engine or complete PCC family.** Each future commerce PCC must be separately owned and implemented. |
| User and Auth modules | User/Auth code and integration slices exist; current Auth service still performs User lookup/creation, PCCUsers provisioning, JWT issuance and logout/session revocation, while User also owns password login and contains separate purpose-specific OTP logic. | **Transitional and not architecture-conformant.** Auth must become OTP-only; User must own identity, credentials, login continuation, sessions and tokens. User Gateway is not yet implemented/accepted. |
| Shared EventAudit | Code exists under `src/Shared/EventAudit`. | Shared infrastructure exists; its maturity and operational acceptance must be assessed separately. It is not a PCC and does not itself provide policy governance. |
| Shared Traffic Control | Code exists under `src/Shared/TrafficControl`; a separate PCC integration README exists. | Shared traffic-protection infrastructure exists; the PCC policy-management adapter and governed management routes are not implemented as a complete PCC. |
| Shared Monitoring | Code exists under `src/Shared/Monitoring`. | Shared observability/monitoring infrastructure exists; it is not Central PCC or a monitoring PCC. Its completeness and operational guarantees require separate review. |
| Database guards and platform-wide operational controls | Some infrastructure may exist in shared or module-specific locations. | Must be inventoried capability-by-capability. Do not infer a complete central database governance/guard module from scattered guards or providers. |
| Commerce domain modules | Several module folders and varying amounts of code exist. | **Mixed and incomplete.** Each module needs an evidence-based maturity assessment before its Gateway or PCC can be accepted. |

This table deliberately distinguishes an existing shared implementation from the future PCC that may govern it. For example, Shared Traffic Control can execute traffic admission while PCCTrafficControl is still absent. Shared EventAudit can provide audit infrastructure while policy ownership, configuration governance and management routes remain unimplemented.

No other specialized PCC should be reported as implemented merely because its name appears in documentation, a directory, a contract, or a planned route.

## 3. Delivery principles and ordering constraints

1. **Architecture and evidence before implementation.** Inspect current code, module boundaries, existing contracts and failure behavior before designing each stage.
2. **Every module has its own PCC and Gateway.** These are mandatory parts of the module, not independent parallel products or optional add-ons.
3. **The owning PCC is directly integrated with its own module.** It governs only capabilities that the module can actually execute; no generic policy may pretend to create a missing domain capability.
4. **The module Gateway is the mandatory external entry point.** Other modules must use the destination module's Gateway to consume either its domain capabilities or its PCC capabilities.
5. **No separate PCC Gateway beside the module Gateway.** For example, PCCUsers is exposed through User Gateway; it does not get a parallel PCCUsers Gateway.
6. **Internal calls stay internal.** A module's own PCC and domain/application layers use explicit internal contracts and do not loop through their own external Gateway.
7. **Shared Gateway primitives are not a global router.** Shared code may provide identity, contract, validation, authorization-hook, lifecycle, error, correlation and idempotency primitives without forcing every request through a central hop.
8. **O-MMG and O-GMCPDE are distinct.** O-MMG governs module registration/lifecycle/compatibility/dependencies/adoption; O-GMCPDE coordinates multi-module chained/parallel/dependent operations using participant Gateways and verified outcomes.
9. **Infrastructure is not its PCC.** Shared EventAudit, Monitoring, Traffic Control, database protection and other platform capabilities are built and hardened as modules/infrastructure; their PCCs and Gateways are part of the owning module boundary.
10. **No unsafe shortcuts.** No weakening/skipping tests, hidden bypasses, direct cross-module database access, or production-readiness claims based only on CI.
11. **AI and Bots remain optional execution capabilities.** Their outage must not break deterministic core operations or security controls.
12. **Revisit the order when dependency evidence changes.** Any reordering must record the dependency reason and impact review.

## 4. Staged implementation sequence

### Stage 0 — Architecture and documentation reconciliation

**Goal:** establish one coherent source of truth before more PCC code is written.

Work:
- Reconcile PCC overview, architecture, level documents, capability catalogue, PCCUsers documentation and module-specific PCC boundaries.
- Reconcile Auth/User/PCCUsers ownership against the explicit [ownership and transition contract](./Users/PCCUsers/Docs/Auth-User-PCCUsers-Ownership-and-Transition.md).
- Record which PCCs have code, which have documentation only, and which have no dedicated boundary yet.
- Separate Designed, Code-present, Tested, Integrated, Operationally accepted and Production accepted.
- Inventory current User, Shared infrastructure and commerce module maturity without assuming folder presence means completeness.
- Record the current main/feature-branch documentation divergence; do not silently merge or cherry-pick unrelated history.
- Confirm module ownership, public contracts, dependency types and Gateway responsibilities.
- Record current-versus-target Auth/User/PCCUsers behavior without describing the target as implemented.

Exit gate:
- No contradictory PCC ownership or implementation-status claims remain in the authoritative documents.
- A reviewed module/capability inventory and open-decision list exist.

### Stage 1 — Shared Gateway contract foundation

**Goal:** define and implement reusable technical primitives from which every module can provide its own mandatory Gateway. This is not a separate PCC Gateway, not a global request router, and not a replacement for module-owned Gateways.

Design and implementation scope:
- Stable module identity and trusted module registration/manifest contract.
- Versioned Gateway contract metadata and compatibility declarations.
- Separate contract namespaces for module-domain operations and module-PCC operations.
- Authenticated module/service identity and trusted caller context.
- Standard request validation, bounded invocation, error envelopes and retryability semantics.
- Reusable authorization hooks that delegate policy decisions to the owning PCC; no parallel authorization authority.
- Correlation, causation, idempotency and audit metadata propagation.
- Lifecycle/readiness and dependency primitives that individual module Gateways can consume.
- No direct access to another module's database, repositories or private domain services.
- No mandatory network hop through a shared/global Gateway Core.

This stage establishes shared primitives and standards only. It does not create one central Gateway through which every module request must pass, does not create Central PCC's lifecycle policy engine, and does not create any module's domain-specific Gateway or PCC capability by itself.

Exit gate:
- Shared contract primitives and conformance rules are versioned and tested.
- A module can expose its own domain and PCC operation contracts without surrendering ownership.
- Provider absence, incompatibility, timeout, draining and deactivation produce intentional outcomes, not unexpected 500s.
- Security-sensitive calls fail closed when required identity, authorization or integrity evidence is unavailable.

### Stage 2 — User module stabilization and User Gateway

**Goal:** stabilize the Auth OTP capability and User lifecycle ownership, then establish User's mandatory external Gateway for both User capabilities and authorized PCCUsers capabilities.

Work:
- Refactor Auth to own OTP mechanics only (purpose-bound issue/delivery/verification/consumption); move User lookup/creation, login continuation, password and credential workflows, challenges, sessions and JWT/token lifecycle behind User-owned orchestration.
- Replace User's duplicated purpose-specific OTP mechanics with the shared Auth OTP contract while keeping User as owner of password setup and contact-ownership workflows.
- Remove Auth's direct User/PCCUsers lifecycle dependencies and remove PCCUsers from generic shared Auth infrastructure.
- Identify all User write paths and lifecycle transitions, including registration, OTP, password flows, deletion/deactivation and Seller-related transitions.
- Define stable User identity/profile and lifecycle contracts.
- Formalize narrow internal User-to-Auth OTP and User-to-PCCUsers access-governance contracts; internal calls do not pass through User Gateway.
- Design and implement User Gateway as the single external entry point for User domain operations and authorized PCCUsers operations. The Gateway is part of User; it is not a separate PCCUsers Gateway.
- Keep User's internal PCCUsers integration on explicit internal contracts; do not loop internal calls through User Gateway.
- Remove ambiguous ownership and competing sources of truth.
- Verify Redis/Mongo failure behavior, recovery, idempotency and security invariants.
- Establish the operational and test evidence required for the User module's accepted baseline.

Exit gate:
- User module contracts and lifecycle behavior are reviewed and accepted.
- User Gateway is versioned, authenticated, bounded, tested and exposes only real User/PCCUsers capabilities.
- Other modules can consume User-owned capabilities only through User Gateway; User identity/profile ownership remains inside User.

### Stage 2B — PCCUser Gateway Management contract and governed User access transitions

**Goal:** define the post-User-Gateway management contract for controlled Role/Level and access-governance transitions. This is a named future stage, not a separate Gateway and not a claim that the feature exists today.

Work:
- Define the versioned User Gateway operations for authorized consumers to request a User Role/Level transition or record eligibility for a later authorized transition.
- Keep PCCUsers as the policy authority for Role/Level assignment, authority ceilings, Permission/Scope checks and the configurable promotion mode.
- For Seller promotion, require both the configured administrative approval and explicit applicant consent; application approval alone must not mutate User access.
- Define the configurable policy outcome: either an authorized automatic Role transition through User Gateway or a durable eligibility/ready-for-promotion record for a later authorized action.
- Define evidence verification, caller capability, consent binding, idempotency, duplicate handling, pending/retry/recovery, audit and versioned result semantics.
- Keep SellerApplication independent: its Gateway owns application workflow; it calls User Gateway only for authorized User access transitions. No direct User/PCCUsers service or repository bridge is allowed.

Exit gate:
- The User Gateway contract and PCCUsers policy mode are versioned and reviewed.
- Administrative approval and explicit consent are independently verifiable.
- Automatic transition and eligibility-only modes are deterministic, auditable and idempotent.
- Failure and retry behavior cannot create an unauthorized or duplicate Role/Level transition.
- No SellerApplication activation is enabled until its own Gateway and the User Gateway Management contract are accepted.

### Stage 3 — PCCUsers completion through User Gateway

**Goal:** complete the User-owned PCC and expose its authorized external contract through the already established User Gateway. PCCUsers does not have a separate Gateway parallel to User Gateway.

Order:
1. Define the PCCUsers capability catalogue and versioned operations that User Gateway is allowed to expose.
2. Keep PCCUsers-to-User internal integration on explicit module-internal application contracts.
3. Route every external consumer request for PCCUsers operations through User Gateway, with the appropriate PCCUsers authorization and audit checks.
4. Complete PCCUsers domain and application semantics, including Permission and Scope evaluation, composition and conflict rules.
5. Complete UserGroup, trusted Tag-attribute integration, delegation and AccessChangeRequest workflows where approved by the architecture.
6. Complete authorized governance/query operations and expose only accepted operations through User Gateway.
7. Complete persistence, audit/outbox, reconciliation and downstream consumer integration.
8. Run migration disposition, security, concurrency, failure-injection and end-to-end acceptance.

PCCUsers remains responsible only for User access/account governance. It must not absorb Seller Application business policy, Tag ownership, Address policy, Order/Payment policy or other commerce behavior.

Exit gate:
- External PCCUsers operations are exposed through User Gateway; no separate PCCUsers Gateway exists.
- User identity remains owned by User.
- Permission/Scope decisions and workflows have complete deterministic semantics.
- All required tests and operational gates pass without skips or weakened assertions.
- Only then may PCCUsers be called stable/accepted.

### Stage 4 — General backend infrastructure and platform modules

**Goal:** stabilize reusable non-commerce infrastructure and expose their public contracts before commerce orchestration expands.

Candidate workstreams (final order depends on dependency analysis):
- Shared EventAudit: durable event/audit contracts, dispatch, inbox/outbox, idempotency, correlation, retention and failure/recovery behavior.
- Shared Traffic Control: route catalog, rate/capacity admission, abuse/flood protection, safe route disablement and operational telemetry.
- Database protection and management: database health/readiness, connection/replica-set guards, transaction safety, migration/backup/restore controls, integrity checks and bounded operational actions.
- Monitoring/observability: metrics, health/readiness, structured logs, traces/correlation, alerting signals and privacy-safe diagnostics.
- Other shared security guards, request context, secrets/storage and infrastructure capabilities identified by repository audit.

For each workstream:
- Separate shared runtime infrastructure from its future PCC policy owner.
- Complete the module's domain/contract/infrastructure boundary together with its own PCC boundary and dedicated Gateway.
- Ensure the module Gateway exposes only real domain operations and supported PCC operations.
- Validate failure modes, overload, dependency outage, recovery and operational evidence.
- Identify the specialized PCC owner from domain responsibility; do not decide ownership by folder location alone.

Important ownership notes:
- EventAudit is shared evidence infrastructure; it is not the owner of every domain's audit policy.
- Traffic Control executes traffic-protection policies; PCCTrafficControl will govern its supported policy changes through a PCC adapter.
- Monitoring provides observability; Central PCC may consume readiness evidence, but it does not own every module's metrics or domain alert policy.
- Database guards protect data infrastructure; privileged database management must be separated from User access governance and must preserve immutable platform safety constraints.

Exit gate:
- Each selected infrastructure module has a documented owner, its own PCC boundary, its own Gateway, stable contracts and verified operational behavior.
- Its PCC is directly integrated with its owning module; other modules consume its domain/PCC capabilities only through its Gateway.

### Stage 5 — Commerce module readiness and Gateway completion

**Goal:** build the PCCCommerce ecosystem from real, independently owned commerce modules.

Work:
1. Inventory commerce modules and classify each as incomplete, partially implemented, code-complete, tested, Gateway-ready or accepted.
2. For modules that are already sufficiently complete, verify their existing domain capability, specialized PCC boundary and dedicated Gateway as one module-owned unit.
3. Ensure each Gateway exposes only stable domain operations/events and supported PCC capabilities that the module can execute.
4. Then complete incomplete commerce modules together with their own PCC and Gateway, including domain invariants, persistence, APIs, events, audit, failure handling and tests.
5. Do not postpone the Gateway or PCC as optional add-ons after module completion; their contracts must be designed with the module and implemented as the relevant capabilities become executable.

Potential commerce owners include Seller Application, Customers, Products, Cart, Order, Payment and other commerce modules. The exact inventory and sequence must follow repository evidence, not assumptions.

PCCCommerce is only the organizational grouping for these specialized PCCs. It must not become a shared policy engine or shared owner of commerce data.

Exit gate:
- Each selected commerce module is independently accepted at its declared scope.
- Its own Gateway is versioned, lifecycle-aware and tested.
- Its PCC governs only implemented capabilities and is directly integrated with its owner module.
- Other modules consume both domain and PCC capabilities only through that module's Gateway.

### Stage 6 — O-GMCPDE and PCC-GMCPDE

**Goal:** introduce cross-module chained/parallel/dependent event coordination only after source modules and their contracts are reliable.

Work:
- Define O-GMCPDE as an independent coordination capability, not a replacement for domain workflows.
- Consume the dedicated Gateways of participating modules and their verified domain events; never reach into module repositories or call a participant's PCC internals directly.
- Define dependency graphs, ordering, parallel execution, concurrency limits, timeouts, retry, idempotency, compensation, pause/resume, drain and recovery.
- Persist durable workflow state and provide reconciliation for interrupted executions.
- Distinguish rollback, forward recovery, compensation and manual intervention.
- O-GMCPDE itself has its own specialized PCC (PCC-GMCPDE) and its own Gateway, like every other module. PCC-GMCPDE governs only O-GMCPDE's coordination capabilities.
- Keep Order, Payment, Inventory, User and Seller business decisions in their source modules/PCCs.

Exit gate:
- Coordination behavior is durable, bounded, observable and fault-tested.
- PCC-GMCPDE governs only O-GMCPDE capabilities through explicit contracts.

### Stage 7 — Remaining specialized PCCCommerce capabilities

**Goal:** complete the commerce modules' own PCC and Gateway units. The mandatory module-level PCC/Gateway boundary is designed with each module; advanced policy capabilities are implemented only when the corresponding domain behavior and enforcement contracts are ready.

Candidate capabilities:
- PCCSellerApplication, PCCCustomers, PCCProducts, PCCCart, PCCOrder, PCCPayment and other module-specific PCCs.
- PCC configuration for commerce UI/UX: themes, layout, banners, display composition and presentation policies.
- Commerce personalization, merchandising and recommendation policies.
- Commerce AI feature configuration and bounded provider/model settings.
- Commerce Bot capabilities, schedules, scopes and operational settings.

Each is a separate policy authority. UI/UX configuration is a commerce-owned PCC capability where it controls the commerce experience; it is not a generic Central PCC policy engine. AI and Bot configuration must remain optional to the core module behavior and must not grant AI/Bots authority outside approved policy.

Exit gate:
- Every PCC has a named owner module, typed policy/configuration contracts, authorization, audit, versioning, validation, safe publication and recovery behavior.
- No policy family is implemented in a shared PCCCommerce engine.

### Stage 8 — Central PCC lifecycle governance

**Goal:** implement platform-wide module and relationship governance after manifests and Gateways exist across the platform.

Work:
- Trusted Module Registry and manifest verification.
- Dependency graph and compatibility resolution.
- Activation, deactivation, suspension and lifecycle transitions.
- Impact analysis and consequence planning.
- Safe execution ordering, in-flight drain and recovery.
- Protected foundational modules and non-overridable platform invariants.
- Health/readiness evidence, lifecycle audit and reconciliation.

Central PCC must not own the domain policy of PCCUsers, PCCTrafficControl or commerce PCCs.

Exit gate:
- Lifecycle operations are graph-aware, previewable, auditable and safe under partial failure.
- Unsafe changes are rejected before execution.

### Stage 9 — O-CMC / O-CMCPA and O-PaaP operationalization

**Goal:** provide cross-PCC policy-management capabilities without centralizing policy ownership.

- O-CMC/O-CMCPA manages authorized workflows for creating, validating, reviewing, approving, publishing and retiring policy/configuration owned by specialized PCCs.
- O-PaaP governs whether and how policies themselves may be created, changed, overridden, delegated, activated or retired.
- Each owning PCC remains authoritative for its policy family.
- Higher-order security/platform constraints remain non-overridable by lower-level policy.
- Policy changes require typed schemas, versioning, provenance, approvals where required, safe publication and recovery.

These capabilities depend on multiple real PCCs and stable governance contracts; their terminology or documentation alone is not implementation.

### Stage 10 — API surfaces, UI integration and platform acceptance

**Goal:** expose only accepted governance capabilities through secure, versioned management APIs and interfaces.

Work:
- Implement API routes only after their owning contracts and authorization paths are accepted.
- Keep route admission (Traffic Control), business authorization (owning PCC/domain), and module lifecycle (Central PCC) separate.
- Build administrative UI/UX as a client of published management contracts; UI visibility is never authorization.
- Add operational dashboards and diagnostics without leaking secrets or protected policy internals.
- Run end-to-end, adversarial, load, concurrency, dependency-failure, restore/recovery and upgrade compatibility acceptance.
- Publish a capability matrix with implementation, test, integration and operational evidence.

Exit gate:
- No route or UI is advertised as available unless its backend contract, authorization, audit, validation and failure behavior are implemented and accepted.

## 5. Status vocabulary — mandatory in all PCC documentation

Use these labels consistently:

- **Concept:** an idea under discussion; no approved design or code implied.
- **Designed:** a reviewed design exists; no code implied.
- **Code present:** some implementation exists; completeness and correctness are not implied.
- **Implemented:** the declared scope is complete in code and reviewed.
- **Tested:** required tests for that declared scope pass; test coverage and skips are reported.
- **Integrated:** real consumer/provider contracts are connected and verified.
- **Operationally accepted:** deployment, failure, recovery, monitoring and operational evidence meet acceptance criteria.
- **Production accepted:** explicit production-readiness and rollout approval exists.

A capability may be Code present but not Implemented, Implemented but not Integrated, or Tested but not Operationally accepted. Never collapse these states into a single "complete" label.

## 6. Change control for this roadmap

- This roadmap is a planning baseline, not a frozen promise that every stage must be executed unchanged.
- Reordering requires a documented dependency reason and impact review.
- New ideas should first be assigned to an owning module/PCC and classified as shared infrastructure, domain policy, configuration, execution, AI or Bot behavior.
- Do not create a PCC merely to give a feature a settings page.
- Do not create API routes before ownership, contract, authorization, audit and failure semantics are known.
- Do not merge branches or authorize production migrations as an implied consequence of roadmap approval.
