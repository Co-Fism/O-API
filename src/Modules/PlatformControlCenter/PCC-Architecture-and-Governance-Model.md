# O-API PCC Architecture & Governance Model

> **Status: approved architectural direction / evolving design.** This document consolidates the PCC decisions reached across the recent O-API architecture discussions. It is an architectural source of direction, not evidence that every described PCC, policy engine, module, gateway, bot, AI integration, UI, or lifecycle workflow is implemented. Details may evolve as the system is designed and validated; changes must preserve the ownership, security, and independence principles below unless an explicit architecture decision supersedes them.

## 1. O-API's four foundational pillars

O-API is built around four equally foundational pillars:

1. **Security** — security is a system-wide invariant, not an optional feature or paid tier.
2. **Configurability and customization** — supported behavior, policies, and settings should be governable and changeable without requiring code changes for every adjustment, within explicit security and compatibility boundaries.
3. **Artificial intelligence** — AI can contribute substantial analytical, recommendation, and generation capabilities, but it is never a runtime prerequisite for core platform operation.
4. **Modularity** — capabilities have explicit ownership and boundaries, and modules connect through stable, versioned contracts rather than reaching into each other's internals.

These pillars reinforce one another. Configurability must not weaken security; AI must operate within governed permissions and policies; modularity must not create unsafe dependency chains or hidden coupling.

## 2. What PCC means in O-API

PCC (Platform Control Center) is O-API's policy, configuration, and governance system. It is not merely a Role/Permission manager, an admin dashboard, a feature-flag service, or a collection of settings screens.

PCC owns the governance of supported policies and configurations across the platform, always within mandatory security guardrails. It determines and governs matters such as:

- who or what may perform an operation, on which resource and scope;
- which supported module capabilities, routes, integrations, and experiences are enabled;
- how module and service dependencies are declared and governed;
- which business, operational, presentation, automation, and personalization policies apply;
- how configuration changes are validated, approved, published, audited, and recovered;
- what consequences a proposed platform or module change may have.

**PCC governs; domain modules execute.** The owning module retains its domain invariants, data ownership, validation, and execution. PCC must not duplicate business logic or become a cross-domain database/repository layer.

Authorization, policy evaluation, configuration resolution, and execution are distinct concerns. A permission to request a change does not imply that the change is safe, valid, compatible, or immediately executable.

## 3. PCC ownership topology

There are specialized PCC authorities and one platform-wide Central PCC. They are complementary, not a single shared policy engine.

### 3.1 PCCUsers

PCCUsers owns policies and settings strictly within the capabilities and bounded context of the User module, including:

- user access governance and authorization policy;
- Role and Level definitions and assignments within the User access domain;
- Permission, Scope, delegation, and account-access governance;
- user account-control status and applicable lifecycle policy;
- other configurable behavior that belongs to the User module.

User remains the owner of identity/profile data (including Full Name), credentials/passwords, login orchestration and continuation, sessions and token lifecycle. Auth supplies OTP mechanics only; User decides the workflow and next lifecycle transition after OTP verification. PCCUsers consumes identity through stable contracts; it must not become the owner of identity/profile data or absorb Seller Application, Order, Payment, Product, or other commerce-domain policies merely because those domains refer to users.

#### Auth, User and PCCUsers ownership

The User module owns identity/profile, credentials and passwords, login orchestration and continuation, privileged-login challenges, sessions, JWT issuance/revocation and User account lifecycle. Auth is a shared OTP capability only: it issues, delivers, verifies and consumes purpose-bound one-time codes. Auth does not create or look up Users, provision PCCUsers, decide login continuation, or own sessions/JWT. User invokes Auth through an OTP contract and decides the next User-owned transition after verification.

PCCUsers owns User access governance, including account-control status, Role/Level, Permission/Scope, delegation and access-policy decisions. It does not own identity, credentials, OTP or login/session lifecycle. User may integrate with PCCUsers through narrow internal application contracts; this is not an external Gateway call. External consumers use the future User Gateway for both User operations and authorized PCCUsers operations. There is no separate PCCUsers Gateway.

**Current-code qualification:** this is the approved target ownership, not a claim that the current code conforms. At the 2026-12-31 baseline, AuthService still accesses User and PCCUsers, provisions identities, issues JWTs and revokes sessions; User also implements separate purpose-specific OTP storage/verification. The current dependency and migration gaps are documented in [Auth, User and PCCUsers — Ownership and Transition Contract](./Users/PCCUsers/Docs/Auth-User-PCCUsers-Ownership-and-Transition.md).

### 3.2 PCCCommerce

PCCCommerce is the organizational grouping for the commerce-domain PCCs and their documentation. It does **not** imply a shared runtime core, shared policy engine, shared database, or dependency between the contained PCCs.

Each commerce module owns a distinct PCC and its own policy/configuration boundary. Examples include:

- PCCSellerApplication — application eligibility, review, approval, and seller-application lifecycle policies;
- PCCCustomers — commerce-customer policies and settings;
- PCCProducts — product-domain policies and settings;
- PCCPayment — payment-domain policies and settings;
- PCCCart — cart-domain policies and settings;
- PCCOrder — order-domain policies and settings;
- other commerce modules and their respective PCCs.

The exact module inventory and names may evolve. The important rule is one bounded policy authority per owning module, not one monolithic PCCCommerce engine.

The PCCCommerce organizational area also contains the commerce-owned configuration domains for:

- AI feature use and AI configuration in commerce workflows;
- Bot capabilities, schedules, and operational configuration used by commerce;
- commerce UI/UX, themes, banners, layout, display composition, and customer experience;
- commerce personalization, recommendation, merchandising, and product-display policies;
- O-GMCPDE configuration and its dedicated PCC (PCC-GMCPDE).

These configuration domains being documented or organized under PCCCommerce does not create mandatory runtime dependencies between AI, Bots, UI/UX, O-GMCPDE, and other commerce modules. Each remains bounded by its own contracts and execution responsibilities. PCCUsers remains outside PCCCommerce.

### 3.3 PCC-GMCPDE

O-GMCPDE (Gateway for Managing Chained-Parallel Dependent Events) is an independent capability/module for coordinating multi-module, chained, parallel, and conditionally dependent workflows and events.

It has its own dedicated policy authority, **PCC-GMCPDE**, organized under the PCCCommerce documentation/ownership grouping for commerce use cases. This is organizational placement only; O-GMCPDE and its PCC are not merged into a shared commerce policy engine.

PCC-GMCPDE governs O-GMCPDE's own concerns, such as:

- which registered workflow patterns and coordination capabilities may be used;
- dependency and sequencing constraints for a workflow;
- parallelism, concurrency, timeout, retry, and compensation policies;
- workflow admission, execution limits, pause/resume, and recovery constraints;
- coordination-level audit, correlation, and operational settings.

It does not own Order, Payment, User, Inventory, or Seller business rules. Those remain with the corresponding module and PCC. O-GMCPDE verifies and coordinates outcomes through versioned contracts and events; it must not replace the source module's domain decision.

### 3.4 PCCTrafficControl

PCCTrafficControl is a separate, specialized authority because backend traffic security and availability require a dedicated boundary. It is not a child policy engine of Central PCC.

Its scope includes backend traffic and API-surface controls such as:

- enabling/disabling or restricting individual API routes and route groups;
- rate limits, quotas, burst controls, concurrency and capacity admission;
- spam, abuse, automated request patterns, and request-flood protection;
- handling and containment of unexpected traffic-related failures;
- protective behavior under overload, dependency degradation, and resource exhaustion;
- route availability and traffic-security policy, monitoring signals, and operational safeguards.

The route-owning module still owns route semantics and business authorization. PCCTrafficControl governs traffic-level exposure and protection. Disabling a route must produce an intentional, documented response rather than an accidental server error.

### 3.5 Central PCC

Central PCC is the platform-wide governance authority for module lifecycle, module relationships, and platform integrity. It is not a central owner of every module's business policies and is not a shared PCC runtime core for specialized PCCs.

Its responsibilities include:

- module registry and trusted module manifests;
- module activation, deactivation, suspension, and lifecycle transitions;
- dependency graph and compatibility relationships;
- governance of which modules may communicate through which Gateway contracts;
- impact analysis before module, integration, or platform-level changes;
- consequence planning and orchestration for safe changes;
- platform-level invariants that prevent changes from making the backend unusable;
- lifecycle audit, health/readiness evidence, and controlled recovery.

Central PCC can block a requested action when its consequences violate platform safety constraints, even when the requester is a Developer or Owner. Administrative authority does not imply permission to bypass foundational platform-safety invariants.

## 4. PCC, Module, and Gateway are one module-owned unit

Every O-API module has three mandatory architectural parts:

1. **The domain module** — owns its capabilities, domain invariants, application use cases, data, validation, and execution.
2. **Its specialized PCC** — owns policy and configuration only for capabilities that the same module actually implements and can execute.
3. **Its dedicated Gateway** — the module's official external entry point for consumers that need either the module's domain capabilities or its PCC-exposed capabilities.

These are not three independent, parallel products. The PCC and Gateway belong to the same module and must be designed, versioned, secured, and evolved with it. A module may begin with a minimal PCC and Gateway surface, but it must not claim policies or Gateway operations for capabilities that do not exist in executable form.

### 4.1 Internal ownership and direct PCC-to-module integration

The specialized PCC is directly connected to its own owning module through explicit internal application contracts. It governs supported behavior and configuration; the owning module validates and executes the resulting operation. This is a direct module-internal relationship, not access to private repositories, database collections, entities, or arbitrary services.

A PCC must not create a feature by defining a setting alone. Every policy/configuration item must map to a real capability owned by that module, a typed/versioned contract and schema, and an identified enforcement point in the module. If the owning module cannot execute a capability, its PCC cannot expose an active policy/configuration for that capability. A future capability may be documented as planned, but cannot be presented as operational.

### 4.2 Gateway is the mandatory external entry point

A module's own Gateway is the only supported entry point for another module to consume either:
- the destination module's domain/application capabilities; or
- the destination module's specialized PCC capabilities, including authorized policy-management or policy-query operations.

For example, Address sends a Full Name update through **User Gateway**; it does not write to User storage or call User repositories. User consumes Cart capabilities through **Cart Gateway**. A module that needs an authorized PCCUsers operation also enters through **User Gateway**; there is no separate PCCUsers Gateway parallel to User Gateway.

The destination Gateway exposes separate, purpose-specific, versioned operation contracts for domain capabilities and PCC capabilities. It authenticates the calling module, establishes trusted caller identity, checks the relevant operation-level capability and applicable PCC policy, validates input/evidence/version, and dispatches to the correct owning application boundary. It must not expose arbitrary repository access or generic object mutation.

The Gateway is an inbound boundary of its owning module. A consumer calls the destination's Gateway; it does not use its own Gateway as a proxy to reach arbitrary modules.

### 4.3 Internal calls do not loop through the module Gateway

The owning module's internal components do not call their own external Gateway to reach one another. The module's PCC and domain/application layers use explicit internal contracts. The Gateway is for callers outside that module boundary. This preserves the direct PCC-to-own-module relationship while ensuring that all cross-module use passes through the destination's Gateway.

### 4.4 Shared Gateway primitives do not create a global router

Reusable primitives may standardize contract metadata, authenticated service identity, validation, authorization hooks, error envelopes, correlation, idempotency, telemetry, and lifecycle checks. They may be packaged as shared code or infrastructure, but they must not create a mandatory network hop or a universal central request router.

O-MMG is the capability for module registration, lifecycle, compatibility, dependency, adoption, and transfer management. It is not the dedicated Gateway of every module and is not a universal business-request router.

### 4.5 Independence and policy ownership

1. Every domain module owns its domain behavior, data, invariants, and execution.
2. A module's specialized PCC owns policies and supported settings only for that module's bounded capabilities.
3. Every module has its own dedicated Gateway; the Gateway and PCC are parts of the same module boundary.
4. Cross-module consumption of either domain capabilities or PCC capabilities must use the destination module's Gateway.
5. The PCC is directly connected to its own module internally through explicit contracts; it does not need to call its own external Gateway.
6. No module may access another module's private entities, repositories, database collections, or internal services.
7. PCCs do not share a central policy engine or transfer policy ownership to one another.
8. Central PCC governs module lifecycle and relationships; it does not decide the domain meaning of specialized policies.
9. O-GMCPDE coordinates multi-module workflows but does not replace the authority or execution of participating modules.
10. Organizational folder placement does not imply runtime dependency, common lifecycle, or common data ownership.

A module together with its PCC and Gateway is one bounded governance/execution/integration unit. It may be independently developed and may be disabled only when dependency and platform-safety analysis permits it.

## 5. Module manifests, dependencies, and Gateway awareness

Modules must be discoverable through explicit, trusted, versioned metadata rather than assumptions based on names or incidental imports.

A future Module Manifest contract should declare at least:
- stable module identifier, version, compatibility range, and lifecycle capabilities;
- owning domain, its specialized PCC, and its dedicated Gateway identity;
- versioned domain-operation and PCC-operation Gateway contracts;
- declared dependencies and dependency type;
- required capabilities versus optional integrations;
- health/readiness signals and activation prerequisites;
- supported lifecycle transitions and safe-shutdown hooks;
- data/event contracts and compatibility constraints;
- whether a dependency is required for core operation or only for a feature.

Every module Gateway must expose only operations the owning module actually supports. Domain operations and PCC operations must be distinguishable in the contract catalogue and have their own authorization requirements. A consumer must not infer that a PCC feature exists merely because a generic Gateway endpoint exists.

Dependency categories should distinguish at least:
- **Hard dependency:** the consumer cannot safely perform its core function without the provider.
- **Soft dependency:** the consumer can continue in a documented degraded mode.
- **Optional dependency:** the consumer's core behavior must remain functional without the provider.
- **Critical/platform dependency:** disabling the provider threatens a foundational platform capability or overall backend viability.

A dependency declaration must identify the affected capability, not merely list another module. The same provider may be hard-required for one feature and optional for another.

Gateways must be dependency-aware and state-aware. They should use trusted registry/lifecycle information and contract compatibility, and distinguish states such as active/ready, activating, draining, deactivating, disabled, degraded, and incompatible. The exact state machine is to be designed and versioned.

A Gateway must not turn a planned module deactivation into an unexpected 500 response. It should reject or defer new work with an intentional, stable, documented error/result, while in-flight operations follow the declared drain/recovery policy. Protected operations fail closed when a required authorization or integrity check is unavailable.

## 6. Central PCC: impact and consequence management

Module activation/deactivation is a platform change, not a simple boolean toggle.

For example, disabling the User module may affect authentication, sessions, carts, orders, seller workflows, addresses, customer-facing APIs, background jobs, and other consumers. Central PCC must discover the actual declared dependency graph and evaluate consequences before allowing the change.

A proposed lifecycle operation should follow a controlled process:

1. **Request and authorization:** authenticate the actor and verify scoped permission to request the change.
2. **Manifest and graph resolution:** load trusted module metadata, dependency edges, versions, and current lifecycle states.
3. **Impact analysis:** identify direct and transitive consumers, affected capabilities, routes, jobs, events, workflows, and external contracts.
4. **Consequence classification:** determine what must stop, what can degrade, what can continue, and what must be migrated or compensated.
5. **Safety evaluation:** reject changes that violate protected platform invariants or would make the backend unviable.
6. **Plan generation:** produce an explicit consequence plan with ordered actions, preconditions, expected outcomes, recovery options, and irreversible steps.
7. **Preview and approval:** show the plan to the requester; require stronger verification, independent approval, or a maintenance window when policy/risk requires it.
8. **Execution preparation:** stop admitting new work where appropriate, notify consumers, drain in-flight work, and persist the operation state.
9. **Controlled execution:** apply the planned transitions in dependency-safe order and verify each step.
10. **Post-change verification:** check module health, route behavior, Gateway contract availability, workflow state, and platform readiness.
11. **Recovery/compensation:** execute only the recovery steps that are safe and defined; otherwise stop and escalate with durable evidence.
12. **Audit and closure:** record actor, reason, graph/manifest versions, plan, approvals, steps, results, and remaining consequences.

### 6.1 Cascade behavior

A hard dependency may require a dependent capability or module to be disabled, suspended, or placed into a restricted mode before the provider is disabled. This must not be a blind recursive cascade: each consumer's own dependencies, active work, and safety requirements must be analyzed.

Soft dependencies may permit a documented degraded mode. Optional dependencies should not force unrelated consumers to stop. Critical dependencies may make the requested change non-executable without a migration, replacement, or explicit platform-level recovery plan.

### 6.2 Protecting foundational modules

A Developer must not be able to disable a foundational module such as User if doing so would make the backend unable to authenticate, authorize, or serve its required operational control paths. The system should identify such a request as unsafe and block it, or require an explicitly designed replacement/maintenance procedure that preserves equivalent protected capabilities.

Central PCC itself, the mandatory security baseline, required authorization controls, and audit/recovery capabilities need protected lifecycle rules. No ordinary role, including Developer or Owner, should be able to remove the control plane needed to govern or recover the platform.

### 6.3 Rollback is not assumed

Not every action is reversible. The consequence plan must distinguish:
- rollback to a prior known-good configuration;
- forward recovery;
- compensation of completed business operations;
- manual intervention;
- irreversible steps.

Never promise automatic rollback unless the operation has a tested rollback mechanism. Durable operation state, idempotency, bounded retries, reconciliation, and explicit terminal failure handling are required for long-running lifecycle operations.

## 7. AI independence and security boundaries

AI is a major O-API pillar and may participate in many workflows, but **no core module or required platform operation may depend on AI availability or output, even indirectly**.

Mandatory rules:

- Core authentication, authorization, checkout, order creation, payment processing, module lifecycle, traffic protection, audit, and recovery must not require an AI response.
- AI features must be independently enableable/disableable and must have explicit timeouts, budgets, quotas, and failure boundaries.
- When AI is unavailable, the system uses deterministic rules, a conventional algorithm, a safe degraded mode, or rejects only the optional AI feature—not the unrelated core operation.
- AI output is untrusted input. Validate it against typed schemas, policy constraints, domain invariants, and authorization before use.
- AI cannot grant itself access, change its own authority, approve its own privileged actions, weaken PCC policies, or bypass security controls.
- AI may recommend a policy change, but a separately authorized and validated governance workflow must approve and apply it.
- AI-assisted personalization must respect consent, privacy, data minimization, retention, and user preference policies.
- A feature must not be labelled AI-optional if a hidden background dependency still makes its core path wait for or require AI.

AI may be used for analysis, prediction, ranking, summarization, recommendation, content generation, and operator assistance. These are optional capabilities around a deterministic, secure execution core.

## 8. Bots are distinct from AI and are not users

O-API Bots are software actors/automation workers, not human User accounts and not synonymous with AI agents.

Bots can perform small operational tasks (for example scheduling and housekeeping) as well as complex jobs (for example running a behavioral-analysis or product-display algorithm). A bot may use AI for a subtask, but it may also execute deterministic code without AI. AI may also be invoked without a bot.

Bot requirements:

- explicit machine identity and ownership, separate from human User identity;
- least-privilege, scoped capabilities and module/action permissions;
- authenticated service-to-service execution;
- bounded schedules, concurrency, runtime, resource use, and retries;
- idempotency and durable job state for retryable work;
- pause, revoke, disable, and emergency-stop controls;
- provenance and audit evidence for triggers, decisions, actions, and outcomes;
- no implicit privilege from being an internal worker;
- no ability to modify PCC policy or grant itself additional authority.

A bot's effective permission is evaluated through the applicable governance contracts. It must not be modelled as an ordinary human account merely to reuse User login/session flows.

## 9. Commerce configuration: presentation, personalization, and recommendations

PCCCommerce governs supported commerce experience and business configuration through the appropriate commerce-owned PCC boundary.

Examples include:

- store theme, colors, typography, logos, layout, and supported UI composition;
- homepage hero/banner, campaign presentation, sliders, and display scheduling;
- product sorting, merchandising, recommendation, and presentation policy;
- customer segments and approved behavioral signals;
- eligibility and presentation of targeted campaigns or discount offers;
- personalization and frequency/cooldown/exclusion rules;
- configuration of commerce AI and Bot features.

For example, if a customer has a permitted interest profile for digital products, the store may rank relevant digital products more prominently and present an eligible offer. This must be governed by the relevant commerce policy, consent and privacy constraints, and the domain module's eligibility rules.

Important ownership distinctions:

- PCC governs the policy and supported configuration.
- Recommendation/ranking code or service executes the algorithm.
- Bots may schedule or run the algorithm.
- AI may optionally improve analysis, ranking, or summaries.
- Product owns product truth and product-domain constraints.
- Promotion/Coupon owns discount validity, issuance, limits, and redemption.
- The storefront/UI layer renders the approved experience.

Showing an offer is not the same as granting or redeeming it. A recommendation must never bypass price, inventory, eligibility, or promotion validation. Personalization must not depend on AI and must have a deterministic fallback.

## 10. Configuration versus policy versus execution

These concepts must not be conflated:

- **Configuration:** a typed value or supported option (for example, the store's primary theme color).
- **Policy:** a rule that determines permitted or expected behavior (for example, which eligible products may be promoted to a segment).
- **Algorithm/Execution:** the code or service that evaluates data and performs the behavior.
- **AI:** an optional analytical or generative capability that may contribute an input or recommendation.
- **Bot:** an automation actor that triggers or performs bounded work.
- **PCC:** governance and lifecycle management for the policy/configuration surface, including authorization and audit.

A configuration value is not executable code. A policy must have an explicit owner, schema, version, scope, conflict-resolution semantics, and enforcement point. PCC must not become an arbitrary code execution or unrestricted environment-variable editor.

## 11. Security and governance invariants

The following requirements apply across PCCs and all levels:

- default deny for protected operations;
- least privilege, explicit scope, and no implicit all-powerful Developer/Owner;
- mandatory platform security guardrails cannot be weakened by tenant settings or lower-level PCC policy;
- separation of request, approval, and execution for designated high-risk changes;
- strong actor authentication and trusted server-side identity/context;
- tenant and resource isolation;
- typed and validated configuration, bounded values, compatibility checks, and safe defaults;
- immutable/versioned policy and configuration history;
- revalidation immediately before sensitive execution;
- idempotency and concurrency control for state-changing operations;
- secret material stored only behind a dedicated secret-management boundary, never as ordinary PCC configuration or audit data;
- audit evidence with actor, reason, scope, policy/config version, correlation, and outcome;
- fail-closed behavior for protected operations when required authorization/integrity dependencies are unavailable;
- intentional, documented degraded behavior for optional integrations;
- no AI or Bot bypass of governance;
- protected lifecycle controls for Central PCC, security, traffic protection, and recovery foundations.

Security must not be traded for convenience, AI capability, tenant customization, or a higher commercial tier.

## 12. Configuration lifecycle and safe publication

A mature PCC configuration lifecycle should support, as applicable:

1. typed registry and explicit owning module/PCC;
2. schema, validation, defaults, bounds, scope, sensitivity, and compatibility metadata;
3. draft and immutable version history;
4. preview, impact analysis, and simulation;
5. approval/step-up authentication according to risk;
6. scheduled activation where supported;
7. atomic publication of a coherent configuration snapshot;
8. propagation and cache/version fencing across replicas;
9. effective-configuration inspection and safe diagnostics;
10. rollback or forward-recovery strategy;
11. audit and reconciliation of partially completed changes.

Resolution behavior must be defined per configuration family. Security guardrails use restrictive, non-overridable semantics. Presentation settings may support tenant or segment overrides. No universal merge/precedence rule should be assumed.

## 13. PCC levels: NPCC, BPCC, EPCC

PCC remains one standard with cumulative levels:

- **NPCC (Normal):** foundational secure governance and configuration capability.
- **BPCC (Better):** expanded granularity, automation, policy, and operational controls; includes NPCC.
- **EPCC (Enterprise):** advanced governance, assurance, and high-impact operational capabilities; includes BPCC and NPCC.

The mandatory security baseline applies to every level. Advanced capability must not be used to justify weakening Normal-level security.

The ownership boundaries described in this document apply at every level. A specialized PCC owns its own future B/E extensions. For example, advanced custom Role/Level and Scope capabilities belong to PCCUsers, not to a central advanced-PCC module. Commerce-specific advanced capabilities belong to the relevant commerce PCC. Central PCC does not absorb them.

The Normal level should be stabilized first. BPCC and EPCC capabilities can be expanded later without moving domain ownership or breaking the Normal architecture.

## 14. Evolution and implementation discipline

This is a deep, evolving architecture. The current design is not frozen in every implementation detail. Future changes may refine module names, manifests, contracts, dependency state machines, policy resolution, and lifecycle workflows.

However, changes must preserve these invariants unless an explicit architecture decision is recorded:

- four O-API pillars;
- PCC owns policy/configuration governance within security boundaries;
- module and specialized PCC independence;
- Central PCC platform-wide lifecycle and consequence governance;
- PCCTrafficControl's independent traffic-security authority;
- AI is optional and never a core dependency;
- Bots are distinct machine actors, not human users;
- O-GMCPDE and PCC-GMCPDE have independent ownership, with PCC-GMCPDE organizationally grouped under PCCCommerce;
- Gateways use versioned contracts and respect lifecycle/dependency state;
- no hidden cross-module domain/database coupling.

Implementation must proceed incrementally with architecture-first design, explicit contracts, failure-mode analysis, and meaningful tests. Tests must not be skipped, weakened, or suppressed to create a green result. Documentation must distinguish intended architecture, implemented code, CI evidence, and production/operational acceptance.

## 15. O-CMC / O-CMCPA — O-API's comprehensive PCC management capability

**O-CMC** is the concise name for O-API's central management and configuration capability. Its expanded architectural name is **O-CMCPA — Comprehensive Management and Configuration of Policies and Access**.

O-CMC is the capability/system that provides comprehensive management and configuration across PCC policy and access surfaces. It is not another domain PCC and does not replace Central PCC or specialized PCCs. It provides the governed management model and capabilities through which the relevant PCC authorities expose, validate, configure, version, publish, and audit their own policy/access surfaces.

The ownership boundaries remain:

- Central PCC owns platform-wide module lifecycle, dependency, Gateway relationship, impact, and consequence governance.
- Specialized PCCs own the policies and configurations of their respective bounded contexts.
- O-CMC provides the comprehensive management/configuration capability across these authorities without taking over their policy ownership or creating a shared domain policy engine.

O-CMC/O-CMCPA must respect authorization, scope, security invariants, approval requirements, compatibility, audit, and safe publication. A setting being manageable through O-CMC does not mean every actor can change it or that every requested value is valid.

## 16. O-PaaP — Policies as a Policy

**O-PaaP** is the named capability/principle **Policies as a Policy** (the user's coined expansion: "Politics as a Politics"). It makes policy mutability itself subject to policy.

A policy is not freely editable merely because PCC supports configuration. The ability to create, change, override, delegate, activate, or retire a policy must itself be governed by higher-order policies and mandatory security constraints.

O-PaaP establishes a policy-governance hierarchy:

1. **Non-overridable security and platform invariants** — foundational constraints that no ordinary policy, tenant setting, AI output, Bot, Developer, or Owner may weaken through routine configuration.
2. **Platform governance policies** — define platform-wide boundaries, protected capabilities, allowed policy families, and minimum requirements.
3. **Domain/PCC governance policies** — define who may manage which policy families, at what scope, under what approval and validation rules.
4. **Operational/domain policies** — define the actual behavior of a module or capability within the higher-level constraints.
5. **Configuration values and runtime decisions** — concrete values and evaluated outcomes produced within the applicable policy chain.

The exact hierarchy depth and inheritance/composition rules may vary by policy family, but every policy must have an explicit owner, scope, version, schema, permitted mutability, and enforcement point. Lower-level policies cannot override higher-level restrictions. Conflicts must resolve deterministically and safely; ambiguous or invalid policy state must not silently grant additional privilege.

O-PaaP governs at least:

- who may create, read, modify, approve, publish, delegate, disable, or retire a policy;
- which policy attributes are mutable and which are immutable;
- permitted value ranges, schemas, constraints, and compatibility;
- allowed scope, inheritance, override, and precedence behavior;
- whether a change requires review, step-up authentication, multi-party approval, or a maintenance window;
- activation timing, versioning, rollback/forward recovery, and audit;
- how policy changes are validated against superior policies and security invariants.

**O-PaaP is not a permission to make every policy mutable.** A superior policy may declare a lower-level policy or attribute immutable, restrict its possible values, or prohibit overrides entirely. Security invariants remain non-overridable.

## 17. Relationship between O-CMC and O-PaaP

The concepts are complementary and must remain distinct:

| Capability | Primary question | Responsibility |
|---|---|---|
| O-CMC / O-CMCPA | How are PCC policies and access configurations comprehensively managed? | Management/configuration workflows, versioning, validation, publication, and audit across PCC-owned surfaces |
| O-PaaP | Under which policies may a policy itself be changed? | Meta-policy governance: mutability, authority, scope, precedence, approval, and non-overridable constraints |
| Specialized PCC | Who owns the policy domain? | Domain-specific policy authority and evaluation |
| Central PCC | How are platform modules and their relationships governed? | Platform module lifecycle, dependency, Gateway, impact, and consequence management |

O-CMC management operations must be evaluated under O-PaaP before a change is accepted. O-PaaP does not itself become a central domain policy engine; each owning PCC remains authoritative for its policy family, while platform-level constraints remain under the appropriate platform governance authority.

The names and definitions are architectural terminology. They do not claim that these capabilities are already implemented. Their contracts, storage, policy evaluation, and lifecycle mechanisms require staged design and implementation.

## 18. Relationship to existing PCC documents

This document consolidates the recent high-level architecture decisions. It complements rather than silently replaces:

- `PCC.md` — PCC standard overview;
- `PCC-Roadmap.md` — target capability catalogue and policy/feature scope;
- `PCC-Implementation-Roadmap.md` — agreed staged implementation dependency order;
- `NPCC.md`, `BPCC.md`, `EPCC.md` — cumulative level boundaries;
- `Users/PCCUsers/README.md` — User-specific PCC ownership and implementation boundary;
- `TrafficControl/` — Traffic Control-specific architecture and policy boundary.

When a detailed level or module document conflicts with this architecture, record and resolve the discrepancy explicitly; do not assume that this document proves the implementation has already changed.


## 19. Implementation reality and delivery order

The architecture above defines intended ownership and boundaries; it is not evidence that the corresponding PCCs or modules exist in code.

As of 2026-12-31 on `SuperFauther/UPCC-System` at merge commit `9b11df10f98f95024ef12eb3fc04868d8c287305`:
- PCCUsers is the only specialized PCC with a dedicated implementation codebase. Its implementation is partial and incomplete; it is not stable, fully Gateway-integrated, or production-accepted.
- Other specialized PCCs, including PCCTrafficControl and PCC-GMCPDE, are architecture/documentation boundaries only. Their existence must not be inferred from folders, READMEs or contracts.
- Central PCC, O-CMC/O-CMCPA and O-PaaP are architectural capabilities, not completed executable control planes.
- Shared EventAudit, Shared Traffic Control and Shared Monitoring have code under `src/Shared`. They are infrastructure capabilities, not PCC implementations. Their completeness and operational acceptance must be assessed independently.
- The User module is not yet at the stability/acceptance level required to declare PCCUsers complete.
- Commerce modules have mixed and incomplete maturity; each must be audited independently.

The agreed implementation dependency order is recorded in [PCC Implementation Roadmap](./PCC-Implementation-Roadmap.md). In summary: reconcile architecture and evidence; establish shared Gateway contract primitives; stabilize the User module together with its mandatory User Gateway; complete PCCUsers as the User module's PCC and expose its external operations through User Gateway; then harden general backend modules with their own PCCs and Gateways, complete commerce modules with their own PCCs and Gateways, implement O-GMCPDE/PCC-GMCPDE for multi-module coordination, and continue with Central PCC lifecycle governance, O-CMC/O-PaaP and accepted API/UI surfaces.

Shared infrastructure must never be reported as its future PCC. A PCC may govern a module only through an explicit, versioned contract and authorized management boundary.
