# Module Gateway & Integration Architecture

> **Status: Approved architectural direction — planned implementation.** This document records the intended architecture discussed for O-API. It is not evidence that the Gateway Core, module gateways, O-GMCPDE, AI-assisted module installation, or automated deployment workflow have been implemented. The implementation is planned as a module-by-module foundation. Every module must own its specialized PCC and dedicated Gateway as part of the same module boundary; neither is an optional later add-on.

## 1. Purpose

O-API is intended to provide reusable backend capabilities that can be adopted by different applications without forcing every project to rebuild mature infrastructure and domain capabilities from scratch.

The Module Gateway architecture establishes explicit, secure, lightweight communication boundaries between modules while preserving each module's ownership and independence. Its target is more than adding Gateway endpoints: the overall system must coordinate module capabilities end to end while keeping modules independently understandable, operable, replaceable, and safely transferable to another compatible backend host.

Two named capability groups describe important parts of this architecture:

- **O-MMG — Module Management Gateway:** the capability group for module lifecycle and integration management. Its intended scope includes module registration/discovery, lifecycle and availability state, contract/version compatibility, declared required and optional dependencies, secure connection configuration, adoption/installation planning, and controlled detachment or replacement. It must support safe module portability without taking ownership of the module's domain data or business rules.
- **O-GMCPDE — Gateway for Managing Chained-Parallel Dependent Events:** the capability group for coordinating workflows across multiple modules when operations have chained dependencies, independent parallel branches, or event-dependent continuation. Its intended scope includes workflow/step state, dependency evaluation, correlation and evidence validation, bounded parallel execution, ordering constraints, idempotency, timeout/retry behavior, partial-failure handling, compensation/reconciliation, and verified aggregate outcomes.

**Naming and capability boundary:** the mere presence of a Gateway, connector, API endpoint, event consumer, or router does not make the system O-MMG or O-GMCPDE. These names apply only when the corresponding end-to-end capability and its coordination guarantees are actually provided. They are architectural capability names, not a requirement to deploy two separate services: implementation may compose them from Gateway Core primitives and specialized components while preserving clear ownership and contracts.

These capabilities must work together without turning independent modules into a tightly coupled monolith. O-MMG manages the module landscape and safe integration/portability concerns; O-GMCPDE coordinates dependent work and verified events across participating modules. Neither owns the internal domain logic or private persistence of participating modules.

The architecture is designed to:

- Make modules easier to reuse in other products and backend projects.
- Allow a capability to be integrated or replaced with minimal changes to its consumer.
- Keep domain rules and data ownership inside the module that owns them.
- Make inter-module requests explicit, typed, versioned, authorized, observable, and recoverable.
- Avoid unnecessary central routing, heavyweight orchestration, duplicated policy engines, and tight module coupling.
- Provide a stable foundation for future AI-assisted module composition and deployment.

The intended principle is **complex backend, simple integration surface**: a consumer should need to understand a stable contract, not the internal implementation of the module it uses.

## 2. Delivery order and dependency on PCC

The intended sequence is:

1. Reconcile module ownership, PCC boundaries, Gateway contracts, O-MMG and O-GMCPDE responsibilities.
2. Define shared Gateway contract primitives and conformance rules. These are reusable technical building blocks, not a global request router or a separate PCC Gateway.
3. Stabilize the User module together with its mandatory User Gateway. User Gateway is the external entry point for both User capabilities and authorized PCCUsers capabilities.
4. Complete PCCUsers as the User module's PCC. Internal PCCUsers-to-User calls use explicit module-internal contracts; external consumers use User Gateway. There is no separate PCCUsers Gateway.
5. Build or complete every other module together with its own PCC and dedicated Gateway, exposing only capabilities that the module can actually execute.
6. Implement O-GMCPDE/PCC-GMCPDE when participating modules have reliable Gateway contracts and domain outcomes.
7. Implement O-MMG module registration/lifecycle/compatibility/dependency/adoption capabilities and Central PCC lifecycle governance against trusted manifests and module Gateway metadata.
8. Add broader management surfaces and future portability/AI-assisted composition only after contracts, security, and operational evidence are mature.

This order may be adjusted by dependency evidence, but the module-owned PCC/Gateway invariant does not change.

The Gateway architecture must not invent a parallel authorization or policy-management system. The owning module's PCC remains authoritative for that module's policies. A module's own PCC is directly integrated with its own domain module; external modules reach either the domain or PCC surface only through the destination module's Gateway.

## 3. Core ownership boundaries

Every policy, operation, and data set must have one clear owner. Gateways provide communication boundaries; they do not take ownership of the destination module's domain.

### 3.1 User

User owns identity and personal profile data, including identity attributes, full name, username, credentials, and other User-owned profile information.

User validates and executes changes to its own data. Another module cannot update User collections, repositories, entities, or persistence models directly.

#### Auth and OTP ownership

Auth is a reusable OTP capability, not the owner of User identity or the login/session lifecycle. Auth owns purpose-bound OTP request/issue, delivery, verification and consumption, including expiry, attempt limits, replay protection and a verifiable result bound to the declared purpose.

User owns the workflow that uses OTP: identifier resolution, registration and User creation, password setup, contact ownership changes, login continuation and decisions after verification. User invokes Auth through a narrow internal OTP contract. Auth must not look up/create Users, provision/query PCCUsers, decide login continuation, issue JWTs, or manage User sessions. Other modules that need a User-owned transition must call User Gateway; they must not call Auth to bypass User orchestration. If a future module needs an independent OTP capability for its own domain, that must be an explicitly scoped Auth contract, not an implicit User workflow.

**Current implementation qualification:** the v0.32.0 code still has AuthService performing User/PCCUsers lookup/provisioning and token/session behavior, while User contains separate OTP storage/verification for some purposes. These are documented migration gaps, not the target architecture.

### 3.2 PCCUsers

PCCUsers owns the general governance and access-control policy surface for the User capability, including account-control state and the applicable role, level, permission, and authorization decisions.

PCCUsers must remain reusable outside e-commerce. It must not embed commerce-only concepts such as successful-order requirements, Customer qualification, or Seller Application business workflow. Those conditions belong to the relevant domain policy and consumer workflow.

### 3.3 User Gateway

User Gateway is the explicit integration entry point for authorized consumer modules that need User-owned capabilities.

It exposes named, versioned operations with constrained request and response contracts. It authenticates the calling module, checks its registered capability to request the operation, validates the contract, forwards the command to the User application boundary, and returns the actual outcome.

It does not:
- Own User identity or profile data.
- Assign roles or levels independently of PCCUsers.
- Implement User domain rules a second time.
- Accept arbitrary repository updates, generic object patches, or caller-supplied claims of authority.
- Report success before User confirms the operation's durable outcome.

#### User Gateway Management (future stage)

User Gateway is the only external entry point for authorized consumer operations against User and PCCUsers. **PCCUser Gateway Management** is a later governance/integration stage, not a separate Gateway and not a current implementation claim. It defines the controlled contract by which an approved consumer workflow can request a User Role/Level access transition through User Gateway, with PCCUsers remaining the policy authority.

For SellerApplication, the responsibilities remain separate:
- SellerApplication owns application submission, evidence, review, approval/rejection and application lifecycle.
- PCCSellerApplication owns policies for that application workflow only.
- PCCUsers owns Seller Role/Level governance and the applicable access policy; it does not own seller application eligibility or review.
- After the required administrative approval and explicit applicant consent, the configured PCCUsers policy may either authorize an automatic Seller Role transition through User Gateway or create a durable eligibility/ready-for-promotion record for a later authorized action. The policy must not silently assume one mode.
- The User Gateway contract must verify consumer identity/capability, application outcome evidence, consent, policy decision, idempotency and current User/PCC state. It must return the actual durable outcome.
- Failure, timeout or unavailable policy dependencies must leave a recoverable pending/rejected result; no direct User/PCCUsers repository or service bridge is allowed.

This stage depends on stable User lifecycle contracts and an accepted User Gateway. It must not be implemented as a temporary direct integration while SellerApplication is dormant.

### 3.4 PCC and its owning module

Each module's specialized PCC is part of that same module boundary. It owns policies and supported settings only for capabilities the module actually implements and can execute.

The PCC is directly integrated with its own module through explicit internal application contracts. This is not direct database, entity, repository, or private-service access. The module remains responsible for validating and executing its domain behavior.

An external consumer that needs the module's PCC capabilities must use the same dedicated Gateway that serves the module's domain capabilities. PCC is not exposed as a parallel external entry point. For example, authorized PCCUsers operations are exposed through User Gateway; there is no separate PCCUsers Gateway.

PCC ownership remains specialized:
- **PCCUsers:** User access/account governance.
- **PCCSellerApplication, PCCProducts, PCCOrder, PCCPayment, PCCCart and other commerce PCCs:** their respective module policies.
- **PCCTrafficControl:** supported traffic-security policies.
- **PCC-GMCPDE:** O-GMCPDE coordination policies.
- **Central PCC:** platform module lifecycle and dependency governance, not domain policy ownership.

A module cannot configure a capability that it does not implement. A PCC setting must map to a real module operation, enforcement point and typed contract.

### 3.5 Dedicated module gateways

Every O-API module must have its own dedicated Gateway as a mandatory part of the module boundary. Examples include User Gateway, Address Gateway, Product Gateway, Order Gateway, Payment Gateway, Cart Gateway, Shared Traffic Control Gateway, and O-GMCPDE Gateway.

The module Gateway is the official external entry point for consumers that need either:
- the owning module's domain/application operations; or
- authorized operations exposed by the owning module's specialized PCC.

A dedicated Gateway:
- defines explicit, purpose-specific, versioned operations;
- authenticates the calling module and derives caller identity from trusted server-side credentials/context;
- checks operation-level caller capability and delegates applicable policy decisions to the owning PCC;
- validates request shape, contract version, allowed fields, evidence and idempotency;
- dispatches to the correct owning module application or PCC application boundary;
- returns a structured outcome, including rejection, conflict and retryability information;
- keeps internal domain models, repositories, persistence and private services inaccessible.

The Gateway is an inbound boundary of its owning module. A consumer calls the destination Gateway; the consumer's own Gateway is not used as a proxy.

Domain-operation and PCC-operation surfaces must be separately named and authorized. The Gateway must not become a second application layer, duplicate domain service, arbitrary repository API, or policy engine. The owning module continues to execute its own business logic.

Calls between components inside one module do not loop through that module's external Gateway. The owning PCC and domain module use explicit internal contracts.

### 3.6 O-GMCPDE coordination for multi-module operations

O-GMCPDE is the dedicated coordination capability for operations that require multiple modules to approve, validate, or complete steps in a chained, parallel, or conditionally dependent manner.

It is not a universal request router and is not required for ordinary one-to-one module calls. When a workflow requires collective approval or multi-module evidence, O-GMCPDE:
- receives a purpose-specific workflow request through its own Gateway;
- resolves the declared participating modules and their versioned contracts;
- invokes each participant through that participant's dedicated Gateway;
- supports ordered/chained steps and independent parallel branches where the workflow permits;
- collects authoritative allow/deny/accepted/rejected/completed outcomes and verified domain events;
- maintains durable workflow state, correlation, idempotency, timeout/retry and recovery evidence;
- declares aggregate workflow completion only when the configured evidence and approval conditions are satisfied.

Examples include order placement and seller product creation. The exact participants and approval conditions are defined by the relevant workflow and source-module policies; they must not be hard-coded as universal assumptions.

O-GMCPDE does not own Order, Payment, Inventory, Product, Seller or User business rules. Each participant module and its PCC retains authority to validate and approve its own part. O-GMCPDE coordinates the results; it cannot fabricate approval, write into participant databases, bypass a participant's PCC, or mark a dispatched command as completed.

O-GMCPDE is itself a module and therefore has its own PCC-GMCPDE and O-GMCPDE Gateway. PCC-GMCPDE governs only O-GMCPDE's coordination capabilities.

### 3.7 Relationship between O-MMG, O-GMCPDE, and dedicated Gateways

A module's dedicated Gateway is its external entry point. O-MMG and O-GMCPDE are different capabilities that may use or govern metadata about those Gateways, but neither replaces them.

| Concern | Primary capability |
|---|---|
| A module's own domain operations and supported PCC operations | That module and its dedicated Gateway |
| PCC policy ownership and evaluation | The specialized PCC belonging to the owning module |
| Module registration, lifecycle, compatibility, dependency declarations, secure adoption and transfer | O-MMG / Central PCC governance |
| Chained steps, parallel approvals, event-dependent continuation, workflow state and verified aggregate completion | O-GMCPDE with PCC-GMCPDE |
| Simple one-to-one request/response | The destination module's dedicated Gateway |
| Internal PCC-to-own-module interaction | Explicit module-internal application contracts, not the external Gateway |

Secure module transfer remains an end-to-end property requiring versioned contracts/manifests, dependency and compatibility checks, trusted artifact/source verification, least-privilege credentials, configuration mapping, secret isolation, migration boundaries, conformance/security tests, auditable approval, recovery and target-host verification.

Coordination must not erase independence. A participating module remains responsible for accepting or rejecting its own commands, enforcing its invariants, persisting its own state, and publishing facts about its own completed changes. O-GMCPDE coordinates the overall workflow from those authoritative outcomes.

O-MMG and O-GMCPDE may share infrastructure such as contract registries, authenticated service identity, dependency metadata, correlation, idempotency, observability and audit facilities. Shared primitives do not imply a single global router or a mandatory network hop for every module call.

## 4. Communication modes

O-API supports three complementary communication modes. They must not be collapsed into one universal path.

### 4.1 Direct module-to-module request

Use the destination module's dedicated Gateway whenever one consumer needs one explicit domain or PCC capability from that module.

Example:

```text
Seller Application
       |
       v
   User Gateway
       |
       v
 User Application
```

This request does not need to pass through O-GMCPDE merely because the application happens to be an e-commerce backend.

### 4.2 Composite commerce workflow

Use O-GMCPDE when an operation genuinely spans several modules and requires chained or parallel approvals, dependent execution, verified evidence, or coordinated recovery.

Example: placing an order may require Cart, Product, Address, Inventory and Payment approvals or outcomes. O-GMCPDE coordinates the declared participants and their contracts, while the initiating/owning domain module retains the order operation and evaluates the aggregate result.

O-GMCPDE calls the dedicated Gateway of each participant rather than reaching into that module's internals. The participant executes its own use case and returns its own result.

A composite workflow must define:
- Required and optional participants.
- Preconditions and the order/dependencies of steps.
- Per-step idempotency and correlation.
- Timeouts and retry rules.
- Intermediate and terminal states.
- Compensation or reconciliation behavior for partial completion.
- The evidence required before declaring the composite outcome successful.

A distributed commerce workflow is not one database transaction. Payment, stock reservation, order state, and shipment cannot be assumed to commit atomically. Use explicit workflow state, idempotent commands, outbox/inbox delivery, and compensating actions or reconciliation where appropriate.

### 4.3 Asynchronous event communication

Modules publish events that describe facts about state changes they own. Consumers subscribe to events they are authorized and designed to process.

Examples:
- Order publishes that an order was created or reached a defined state.
- Payment publishes that a payment was confirmed, rejected, or refunded.
- Product publishes a stock or catalog state change.
- Shipping publishes dispatch and delivery milestones.
- User publishes that a User-owned profile or account transition completed.

Events are notifications of facts, not remote commands and not proof that an unrelated module has completed its own work. An event name, payload, schema version, producer identity, aggregate identity, and correlation/causation information must make its meaning explicit.

Delivery must be treated as at-least-once unless a specific transport contract proves otherwise. Consumers must be idempotent. Use durable outbox/inbox patterns where required; do not assume exactly-once delivery.

## 5. Example: verified order completion and Customer promotion

Customer qualification is an e-commerce business rule, not a general PCCUsers rule.

An illustrative workflow may require a successfully created order, confirmed payment, valid stock handling, shipment, and confirmed delivery. The exact qualification policy is owned by E-Commerce PCC and the relevant commerce workflow; it must not be inferred from a single untrusted client claim or a loosely related event.

A possible flow:

1. Cart, Product, Address, Payment, Order, and Shipping execute their own use cases through their dedicated contracts as required by the order workflow.
2. Each participating module reports its authoritative outcome and/or publishes its versioned domain event.
3. O-GMCPDE correlates the evidence to the same user, order, and workflow; verifies producer identity, event integrity, expected state transitions, and required completion conditions.
4. O-GMCPDE records the composite workflow outcome and emits a versioned workflow-level fact/event only when its defined evidence is complete.
5. If the commerce policy says this qualifies the user for Customer status, the owning commerce workflow sends a named promotion request to User Gateway with a verifiable order reference/evidence and idempotency key.
6. User Gateway authenticates the consumer, checks the consumer's capability, validates the request, and forwards it to the User application.
7. User applies its own identity/profile rules. PCCUsers independently enforces the applicable User governance and authorization policy. Any User-owned data mutation is executed by User; role/level/account governance remains with PCCUsers.
8. If User needs independent confirmation of the commerce evidence, it uses a narrow, read-only verification contract exposed by the relevant commerce module Gateway. This is a bounded evidence query, not a recursive workflow; the verification path must not call User again.
9. User returns a real outcome. Only after durable completion may User publish its completion event, for example `user.customer.promoted`.
10. O-GMCPDE may correlate that result and publish a final workflow event if the declared workflow requires such an aggregate notification.

The names above are illustrative contract examples, not implemented event names.

A commerce-level event must never be treated as permission to bypass User or PCCUsers. Likewise, a successful User response must not be fabricated from a requested transition. If any required evidence or policy check is unavailable, the operation must remain pending/retryable or be rejected according to its contract; it must not silently succeed.

## 6. Request and response contract

Every Gateway operation must be named and purpose-specific. Prefer constrained commands such as `user.customer.promote` over generic arbitrary update endpoints.

A request contract should define, as appropriate:
- Contract and operation version.
- Authenticated consumer identity derived from trusted server-side credentials/context.
- Subject/resource identifiers.
- Explicit operation-specific input.
- Evidence references and their provenance.
- Idempotency key.
- Correlation and causation identifiers.
- Deadline/timeout budget where applicable.
- Trace context and schema version.

The caller must not be able to grant itself authority by supplying a `source`, `role`, `permission`, or consumer identity field. Consumer identity and capabilities must come from trusted registration and authentication context, then be checked against the relevant PCC policy.

A response should distinguish:
- Completed successfully.
- Accepted/in progress.
- Rejected by validation or domain policy.
- Forbidden for this consumer.
- Not found.
- Conflict or duplicate operation.
- Retryable dependency/service failure.
- Unexpected internal failure.

Illustrative response:

```json
{
  "success": false,
  "status": "REJECTED",
  "operationId": "operation-id",
  "correlationId": "correlation-id",
  "data": null,
  "error": {
    "code": "CUSTOMER_REQUIREMENT_NOT_MET",
    "httpStatus": 422,
    "retryable": false
  }
}
```

HTTP status mapping must be consistent but must not replace stable machine-readable error codes. Typical categories include 400 (malformed request), 401 (unauthenticated caller), 403 (caller lacks capability), 404 (resource not found), 409 (conflict/idempotency conflict), 422 (valid request but domain condition not met), 429 (rate limited), 503 (temporary dependency/service unavailability), and 500 (unexpected internal failure). Avoid exposing secrets, stack traces, internal topology, or sensitive policy details.

A Gateway must not create a successful business record merely because a request was received. Durable operation receipts, audit entries, inbox records, or workflow records may be necessary for reliability, but they must be explicitly distinguished from completed business state. A failed or rejected request must not be represented as a successful promotion, payment, order, or other domain mutation.

## 7. Security and policy enforcement

Security checks are layered and scoped:

1. Authenticate the calling service/module using trusted service identity and secure transport/credentials.
2. Validate that the caller is registered and may invoke the named operation.
3. Ask the relevant PCC authority for the applicable policy/authorization decision where required.
4. Validate resource ownership, operation input, and evidence in the owning module.
5. Enforce domain invariants inside the module, regardless of Gateway checks.
6. Apply traffic controls through the Traffic Control policy path.
7. Record security-relevant audit evidence without leaking credentials or sensitive personal data.

Passing one layer does not imply passing the others. A request may be authenticated but unauthorized, authorized but invalid under domain rules, or valid and authorized but rejected by traffic controls.

Fail closed for protected operations when a required authorization decision or critical verification dependency is unavailable. Do not silently downgrade to permissive behavior. Operations that do not require a disconnected optional consumer or optional integration should remain independently usable.

## 8. Lightweight by default

The architecture must not create a heavyweight connector or central orchestration hop for every operation.

Use:
- The destination module's dedicated Gateway for every cross-module domain or PCC operation.
- Direct internal versioned contracts between a module's PCC and its own domain/application boundary.
- O-GMCPDE only for multi-module chained, parallel, dependent or collective-approval workflows that need coordination.
- Events for asynchronous facts and cross-module notifications.
- In-process application calls for internal work within the same owning module.

Shared Gateway primitives may provide contract metadata, caller context, error envelopes, correlation, idempotency helpers, observability hooks, lifecycle checks and security integration. They must not become a mandatory network hop, a global business router, a separate PCC Gateway, or a new owner of domain policy. Every module's own Gateway remains its external entry point.

The implementation should measure overhead and complexity. A Gateway that adds no meaningful isolation, contract clarity, security, or lifecycle value to a path should not be inserted merely for architectural symmetry.

## 9. Reliability, audit, and recovery

Gateway and composite workflow contracts must define reliability behavior explicitly:

- Idempotency keys are scoped to the consumer, operation, and subject/resource as appropriate.
- Reusing a key with materially different input must be rejected as a conflict.
- Operation state must distinguish received, validated, in progress, completed, rejected, and retryable failure where relevant.
- Timeouts must not be interpreted as proof that the destination did not execute; callers need status lookup or safe retry semantics.
- Outbox/inbox records and consumer deduplication protect event processing against crashes and duplicate delivery.
- Composite workflows need durable step state and recovery/reconciliation for partial outcomes.
- Audit records must identify actor/consumer, operation, target, result, correlation, and policy decision references while excluding secrets and unnecessary PII.
- Replay must be authorized, bounded, observable, and safe against repeating irreversible side effects.

## 10. Reuse and portability across backend projects

A module should expose a stable integration package/contract that can be adopted without importing its private persistence model or requiring consumers to rewrite their business logic around internal implementation details.

The intended portability model includes:
- Versioned public contracts and compatibility rules.
- Explicit required and optional dependencies.
- Replaceable adapters for persistence, messaging, identity, and external providers.
- Declared PCC integration capabilities and policy requirements.
- A clear distinction between module capability and project-specific business policy.
- Migration/adapter guidance for existing applications.
- Conformance tests that verify contract behavior independently of a particular host application.

For example, a reusable User capability should not assume that every host project has Customer, Seller, or Order concepts. A blog may use User and PCCUsers with a different application policy and role/level vocabulary; a commerce application may add Seller and Customer workflows through separate consumers and policy contracts. The reusable User foundation remains identity plus governed access, not an embedded e-commerce user model.

## 11. Future direction: AI-assisted module composition and deployment

A long-term O-API goal is to make reusable backend capabilities easy to adopt in existing backend projects, potentially through a command-driven deployment experience.

Illustrative future experience:

> "I want this backend to have a secure, well-governed User system."

A future assistant/agent could:

1. Analyze the target repository, framework, architecture, existing identity/authentication code, database, deployment topology, and security constraints.
2. Identify compatibility, conflicts, missing dependencies, and migration risks.
3. Select an appropriate reusable User module/package and compatible PCC integration.
4. Map the host project's existing interfaces to the module's stable contracts through explicit adapters.
5. Propose required changes, data migration, configuration, permissions, and rollback plan.
6. Obtain approval for sensitive changes and execute a staged installation/deployment.
7. Run module conformance, security, integration, and migration checks.
8. Verify runtime health and provide an auditable deployment report.

The goal is not to let AI rewrite arbitrary production code without boundaries. AI should analyze and propose a plan; execution must be constrained by versioned manifests, allowlisted operations, explicit approvals for sensitive actions, least privilege, backups/recovery, tests, and observable deployment steps. Existing user data and security controls must not be silently overwritten.

This direction also connects to the broader O-API deployment vision: a customer may eventually initiate deployment to their own host through a simple command and authenticated deployment process. A customer-side deployment agent/control-plane design may discover Docker/host resources, derive safe initial resource ratios, and configure supported runtime controls for the actual environment. Configuration should be adjustable through supported interfaces without requiring a full Docker image rebuild where technically safe. Deployment and resource tuning must remain bounded, explainable, auditable, and reversible.

**Explicit scope exclusion:** Do not build the CLI, AI deployment agent, automated repository migration engine, or customer-host deployment control plane as part of the initial Gateway implementation. This is a future direction. First establish stable module boundaries, contracts, PCC policy integration, security controls, and repeatable manual integration.

## 12. Non-goals and prohibited shortcuts

The following are architectural anti-patterns:

- Routing every module request through O-GMCPDE.
- Requiring all commerce modules to be present for unrelated module operations.
- Turning a dedicated Gateway into a second copy of the destination's domain/application logic.
- Allowing consumers to access another module's database, repository, schema, or private entity.
- Creating duplicate role/permission/policy systems outside the relevant PCC authority.
- Treating a client-supplied flag or event payload as authoritative evidence without source verification.
- Treating message delivery as exactly-once.
- Reporting success before durable completion.
- Swallowing errors, weakening tests, bypassing authorization, or using permissive fallback when a required security dependency is unavailable.
- Introducing heavyweight orchestration for a simple one-to-one request.
- Allowing AI-generated changes or deployment actions to bypass policy, approval, audit, or rollback controls.

## 13. Implementation acceptance criteria

Before a Gateway capability is considered complete, its scope must include:

- A documented owner, consumer set, operation list, and versioned contracts.
- Explicit data and policy ownership boundaries.
- Authenticated service identity and operation-level capability enforcement.
- Direct PCC integration where applicable, without database coupling.
- Positive, negative, unauthorized, malformed, duplicate, timeout, dependency-outage, and recovery tests.
- No skipped, suppressed, or weakened tests to obtain a green result.
- Idempotent command handling and honest completion semantics.
- Structured error responses with stable codes and retryability.
- Audit/correlation coverage without sensitive-data leakage.
- Measured overhead showing that the Gateway remains lightweight.
- Compatibility and conformance tests for reuse outside the original host application.
- For composite workflows, durable state, event verification, partial-failure handling, and recovery/compensation tests.

## 14. Decision summary

The intended O-API architecture is based on these decisions:

1. Every module owns its domain capabilities, its specialized PCC and its dedicated Gateway as one mandatory module unit.
2. A module's PCC directly governs only capabilities that its own module can execute.
3. Every external consumer uses the destination module's Gateway for both domain capabilities and authorized PCC capabilities.
4. A module's PCC-to-own-module integration uses explicit internal contracts and does not loop through its external Gateway.
5. User Gateway exposes both User capabilities and authorized PCCUsers operations; PCCUsers has no separate parallel Gateway.
6. O-MMG governs module registration, lifecycle, compatibility, dependencies and adoption; it is not a global request router.
7. O-GMCPDE coordinates chained/parallel/dependent multi-module approvals and outcomes by calling participant Gateways; it does not replace their domain or PCC authority.
8. Events communicate verified facts asynchronously; workflow completion is declared only after required evidence is satisfied.
9. Shared Gateway primitives are reusable code, not a mandatory central network hop.
10. Automated CLI/AI deployment remains a future direction and is not part of the initial Gateway implementation scope.
