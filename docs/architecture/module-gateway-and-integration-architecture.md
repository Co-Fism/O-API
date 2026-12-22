# Module Gateway & Integration Architecture

> **Status: Approved architectural direction — planned implementation.** This document records the intended architecture discussed for O-API. It is not evidence that the Gateway Core, module gateways, E-Commerce Gateway, AI-assisted module installation, or automated deployment workflow have been implemented. The implementation is intentionally scheduled **after the initial PCC foundation has been built and stabilized**.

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

1. Build and stabilize the initial PCC foundation and its governance boundaries.
2. Define and implement the shared Gateway contracts and lightweight infrastructure.
3. Introduce dedicated gateways incrementally, beginning with the modules and integration paths that need them.
4. Introduce the E-Commerce Gateway for composite commerce workflows where multiple modules must cooperate.
5. Migrate consumers incrementally, preserving existing behavior and test coverage.
6. Explore AI-assisted module composition and deployment only after the contracts, module metadata, security model, and deployment boundaries are mature.

Gateway implementation must not become a reason to delay or destabilize the initial PCC foundation. Conversely, Gateway code must not invent a parallel authorization or policy-management system. PCC is the governance authority; gateways and modules consume its relevant decisions through explicit contracts.

## 3. Core ownership boundaries

Every policy, operation, and data set must have one clear owner. Gateways provide communication boundaries; they do not take ownership of the destination module's domain.

### 3.1 User

User owns identity and personal profile data, including identity attributes, full name, username, credentials, and other User-owned profile information.

User validates and executes changes to its own data. Another module cannot update User collections, repositories, entities, or persistence models directly.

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

### 3.4 PCC Core and specialized PCC authorities

PCC provides the platform governance foundation and common policy/control standards. Specialized PCC capabilities remain separate policy authorities for their own scopes:

- **PCCUsers:** general User policy and User access governance.
- **E-Commerce PCC:** explicit authorization and policy for commerce operations and commerce-specific rules.
- **Traffic Control PCC:** traffic policy, request limits, capacity and traffic behavior.

A specialized PCC may decide whether an operation is permitted in its scope. It does not take ownership of the module's domain data or implementation.

A module may communicate with its relevant PCC contract directly. A Gateway is not a mandatory intermediary for PCC communication. Direct means a direct, versioned service contract—not direct database, entity, or repository access.

### 3.5 Dedicated module gateways

A module may expose its own lightweight Gateway for module-to-module integration. Examples include Product Gateway, Order Gateway, Payment Gateway, Cart Gateway, Address Gateway, and User Gateway.

A dedicated Gateway:
- Defines exactly which operations the module exposes to consumers.
- Establishes caller identity and operation-level capability checks.
- Validates request shape, version, required evidence, and allowed fields.
- Delivers the request to the owning module's application use case.
- Returns a structured response, including meaningful rejection and retryability information.
- Keeps internal domain models, repositories, and persistence details private.

The Gateway is not a second application layer and must not grow into a duplicate domain service. The owning module continues to execute its own business logic.

### 3.6 E-Commerce Gateway

E-Commerce Gateway is the commerce-specific integration and workflow entry point for **composite operations** that genuinely require coordinated participation from multiple commerce modules.

It can coordinate a secure, purpose-specific workflow across dedicated module gateways, collect authoritative module outcomes/events, maintain the composite workflow state, and publish a verified commerce-level event when its defined conditions have been met.

It is not:
- A mandatory route for every request in the application.
- A replacement for dedicated module gateways.
- The owner of Cart, Product, Payment, Order, Address, Shipping, or User domain logic.
- A duplicate PCC or a general-purpose authorization engine.
- A reason to make otherwise independent modules require every commerce module at runtime.

Some commerce workflows may require a complete set of participating modules. That requirement belongs to that workflow's declared dependencies; it must not be imposed on unrelated one-to-one module operations.

### 3.7 Relationship between O-MMG, O-GMCPDE, and dedicated Gateways

A dedicated module Gateway is a bounded integration entry point for explicit operations. It may be used by O-MMG-managed integration arrangements or participate in an O-GMCPDE-coordinated workflow, but it does not automatically provide either capability by existing.

The intended division is:

| Concern | Primary capability |
|---|---|
| Module registration, lifecycle, compatibility, dependency declarations, secure adoption and transfer | O-MMG |
| Chained steps, parallel branches, event-dependent continuation, workflow state and verified aggregate completion | O-GMCPDE |
| A module's own domain rules, data and application use cases | The owning module |
| Platform-wide and specialized policy decisions | The relevant PCC authority |
| Simple one-to-one request/response | The destination module's dedicated Gateway or public contract |
| Composite commerce workflow | E-Commerce Gateway, using O-GMCPDE-style coordination where applicable |

**Secure module transfer is an end-to-end property.** It requires versioned contracts and manifests, dependency and compatibility checks, trusted artifact/source verification, least-privilege credentials, explicit configuration mapping, secret isolation, data migration boundaries, conformance/security tests, auditable approval, rollback/recovery, and verification in the target host. Copying a module folder or exposing an endpoint is not sufficient. Host-specific adapters may change, but the module's stable contract and domain behavior should not need unnecessary rewrites.

**Coordination must not erase independence.** A participating module remains responsible for accepting or rejecting its own commands, enforcing its invariants, persisting its own state, and publishing facts about its own completed changes. O-GMCPDE coordinates the overall workflow from those authoritative outcomes; it must not write into module databases or claim a step succeeded merely because a command was dispatched.

O-MMG and O-GMCPDE may share infrastructure such as contract registries, authenticated service identity, dependency metadata, correlation, idempotency, observability, and audit facilities. Shared primitives do not imply a single global router or a mandatory network hop for every module call.

## 4. Communication modes

O-API supports three complementary communication modes. They must not be collapsed into one universal path.

### 4.1 Direct module-to-module request

Use a dedicated Gateway when one consumer needs one explicit capability from one destination module.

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

This request does not need to pass through E-Commerce Gateway merely because the application happens to be an e-commerce backend.

### 4.2 Composite commerce workflow

Use E-Commerce Gateway when a business operation genuinely spans several commerce modules and needs coordinated validation, execution, or recovery.

Example: placing and fulfilling an order may require Cart, Product, Address, Payment, Order, and Shipping capabilities. E-Commerce Gateway declares the required participants and their contracts, coordinates the workflow, and evaluates the authoritative outcomes.

It should call the dedicated Gateway of each participant rather than reaching into that module's internals. The participant executes its own use case and returns its own result.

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
3. E-Commerce Gateway correlates the evidence to the same user, order, and workflow; verifies producer identity, event integrity, expected state transitions, and required completion conditions.
4. E-Commerce Gateway records the composite workflow outcome and emits a versioned commerce-level fact/event, such as `ecommerce.order.fulfillment.completed`, only when its defined evidence is complete.
5. If the commerce policy says this qualifies the user for Customer status, the commerce workflow sends a named promotion request to User Gateway with a verifiable order reference/evidence and idempotency key.
6. User Gateway authenticates the consumer, checks the consumer's capability, validates the request, and forwards it to the User application.
7. User applies its own identity/profile rules. PCCUsers independently enforces the applicable User governance and authorization policy. Any User-owned data mutation is executed by User; role/level/account governance remains with PCCUsers.
8. If User needs independent confirmation of the commerce evidence, it uses a narrow, read-only verification contract exposed by E-Commerce Gateway. This is a bounded evidence query, not a recursive workflow. E-Commerce Gateway must not call User again to answer that verification request.
9. User returns a real outcome. Only after durable completion may User publish its completion event, for example `user.customer.promoted`.
10. E-Commerce Gateway may correlate that result and publish a final composite event, for example `ecommerce.customer.activated`, if the commerce workflow requires such an aggregate notification.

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
- A direct dedicated Gateway for one-to-one module requests.
- Direct versioned PCC contracts for policy/authorization decisions.
- E-Commerce Gateway only for composite commerce workflows that need it.
- Events for asynchronous facts and cross-module notifications.
- In-process application calls for internal work within the same owning module.

A shared Gateway Core may provide reusable primitives—contract metadata, caller context, error envelope, correlation, idempotency helpers, observability hooks, and security integration—but it must not become a mandatory network hop, a global business router, or a new owner of domain policy.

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

- Routing every module request through E-Commerce Gateway.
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

1. Each module owns its domain, data, application behavior, and dedicated integration Gateway where needed.
2. PCC is the policy/governance authority; modules and Gateways consume relevant PCC contracts directly.
3. PCCUsers remains general-purpose and is not coupled to e-commerce qualification rules.
4. E-Commerce Gateway is a specialized coordinator for composite commerce workflows, not a universal router.
5. Direct one-to-one requests remain lightweight and use the destination's dedicated Gateway.
6. Events communicate verified facts asynchronously; composite events are published only after evidence and workflow conditions are satisfied.
7. Gateways standardize and secure requests/responses but do not execute or own destination domain logic.
8. Reusable contracts are the foundation for future low-change module adoption and AI-assisted deployment.
9. The Gateway architecture is implemented after the initial PCC foundation is built and stabilized.
10. Automated CLI/AI deployment remains a future vision and is not part of the initial implementation scope.
