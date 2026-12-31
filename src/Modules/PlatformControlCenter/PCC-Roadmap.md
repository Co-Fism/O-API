# PCC Capability Catalogue — Target Architecture and Features

> **Status: target capability catalogue — not the implementation sequence.** This document records capability ideas and target behavior. It does not define a monolithic EPCC/PCC runtime and does not claim that listed modules, policies, APIs, UI, integrations or workflows exist in code. Ownership and boundaries in [PCC Architecture & Governance Model](./PCC-Architecture-and-Governance-Model.md) are authoritative. The agreed staged build order is in [PCC Implementation Roadmap](./PCC-Implementation-Roadmap.md).

## 1. Purpose and product value

PCC is the governance standard intended to let authorized platform and tenant operators configure supported platform and commerce behavior without turning all policy ownership into one self-service control-plane module. The experience is delivered by independently owned PCC capabilities as their owning modules become ready.

It combines two distinct but coordinated capabilities:

- **Access Control:** determines who may request which action, on which resource, within which scope, and under which conditions.
- **Platform Control:** defines configurable site behavior, business policies, campaigns, automation, integrations, and operational settings.

The distinction is fundamental: Access Control answers **who may do it?**; Platform Control answers **what should the platform do?** A setting or feature is not automatically owned by the platform owner or a developer. Every operation must have an explicit authorization and execution policy.

This self-service capability is expected to improve O-API's appeal to API buyers by reducing ongoing customization and support dependency, enabling tenant autonomy, and making the platform easier to operate. This is a product opportunity, not a proven acquisition or conversion result.

## 2. Architectural boundaries

PCC is a family of specialized policy/configuration authorities plus platform-wide lifecycle governance. It is not one oversized module.

| Area | Owner | Boundary |
|---|---|---|
| Identity/profile, credentials/passwords, login orchestration, sessions and token lifecycle | User; Auth provides OTP mechanics only | User is the source of truth for human identity and its lifecycle. Auth issues, delivers, verifies and consumes OTPs; User owns the workflow and decides what follows verification. |
| User account/access governance | PCCUsers | User-scoped account control, Role/Level/Permission/Scope governance and User authorization capabilities. It does not own commerce policy. |
| Traffic admission and backend traffic protection | Shared Traffic Control runtime; future PCCTrafficControl policy authority | Shared runtime executes traffic protection. PCCTrafficControl will govern supported traffic policies through a dedicated adapter; it is not implemented yet. |
| Durable audit/event infrastructure | Shared EventAudit | Shared technical evidence and event infrastructure; it does not own every domain's policy. |
| Monitoring and observability | Shared Monitoring and owning modules | Runtime signals and diagnostics; Central PCC may consume readiness evidence but does not become the owner of all monitoring behavior. |
| Database protection and operations | Database/infrastructure owner (to be finalized per capability) | Guards, integrity and operational controls must be separate from PCCUsers and must preserve protected platform invariants. |
| Commerce business policy | The corresponding commerce module's PCC | Seller Application, Customers, Products, Cart, Order, Payment and other commerce domains retain independent PCC ownership. |
| Commerce UI/UX and personalization | Dedicated commerce-owned PCC capability | Themes, banners, layout, presentation, merchandising and personalization; not a shared Central PCC policy engine. |
| Workflow coordination | O-GMCPDE and PCC-GMCPDE | Coordinates cross-module workflows; source modules retain domain decisions. |
| Module lifecycle and dependency governance | Central PCC | Registry, manifests, Gateway relationships, impact/consequence analysis and safe lifecycle transitions only. |
| Cross-PCC policy-management workflows | O-CMC/O-CMCPA, governed by O-PaaP | Manages policy lifecycle workflows without taking ownership of policy families. |

A shared infrastructure implementation is not its future PCC. For example, code under `src/Shared/TrafficControl` does not mean PCCTrafficControl exists; code under `src/Shared/EventAudit` does not mean a dedicated EventAudit PCC exists.

PCCCommerce is an organizational grouping for commerce-owned PCCs. It is not a shared runtime, shared policy engine, shared database or shared owner of commerce domain behavior.

Every module is composed of its domain capability, its own specialized PCC, and its own dedicated Gateway. The PCC is directly integrated with its owning module through internal contracts. Any other module that needs either the destination's domain capability or its PCC capability must enter through that destination module's Gateway. For example, Address uses User Gateway to submit Full Name; a consumer needing PCCUsers operations also uses User Gateway. There is no separate PCCUsers Gateway parallel to User Gateway. No PCC or module may reach into another module's private repositories, collections or internal domain services.

## 3. Policy evaluation context (not a shared universal policy engine)

Protected operations need a consistent decision context, but policy ownership and evaluation remain with the owning PCC/domain. This vocabulary does not create one shared authorization engine for all modules. PCCUsers governs User-scoped access; commerce and platform policy families remain with their respective owners. The following context is a design vocabulary that each owner may adopt through versioned contracts:

- **Subject:** user, group, service account, bot, or AI agent.
- **Action:** read, create, update, delete, publish, approve, configure, delegate, execute, or another explicitly registered action.
- **Resource:** configuration item, campaign, coupon, banner, payment gateway, seller, product, workflow, security setting, or another resource.
- **Scope:** platform, tenant, module/domain, group, individual, or specific resource.
- **Context:** ownership, tenant boundary, resource state, time window, risk, authentication strength, request origin, and other applicable conditions.
- **Policy result:** Allow or Deny, with an internal reason, policy/version reference, and audit correlation.

### 3.1 Allow and Deny

- Default is **Deny** when no applicable Allow exists.
- Explicit Deny overrides ordinary Allow within its applicable scope.
- Higher-level security guardrails cannot be overridden by lower-level settings.
- An Allow never expands beyond its declared scope.
- Permission to create does not imply permission to publish, approve, delete, or delegate.
- Authorization is checked server-side for every protected operation; hiding a UI control is not authorization.
- Tenant and resource ownership must be checked from trusted server-side context, not request-supplied tenant identifiers alone.
- Policy conflicts and unavailable authorization dependencies fail closed for protected operations.

### 3.2 Scope hierarchy

Supported scope dimensions should include:

1. **Platform:** global platform-level configuration and governance.
2. **Tenant / Organization:** one customer's site and its data.
3. **Module / Domain:** a bounded business area such as campaigns, payment, sellers, or notifications.
4. **Group:** a named set of users or operators.
5. **Individual:** a specific user or service identity.
6. **Resource:** a specific campaign, seller, product, document, configuration, or operation.

Scope is part of the authorization decision, not a descriptive label. A tenant-level grant must not cross tenant boundaries. Resource-specific access must verify the resource's actual owner and tenant.

### 3.3 Groups and individual assignments

The system should support group-based grants and restrictions, individual exceptions, and resource-specific assignments. Group membership and individual overrides must be versioned and audited.

The effective policy must be deterministic. A lower-scope Allow cannot bypass a higher-scope guardrail or an applicable explicit Deny. Policy resolution rules must be defined per policy family where simple inheritance is insufficient.

## 4. Three configurable execution modes

Authorization and execution policy are separate decisions. An Allow means the subject may request the action; it does not necessarily mean the action executes immediately.

Every operation may be assigned one of three configurable execution modes, based on subject, group, action, resource, scope, and context:

### 4.1 Immediate

Execute after ordinary authorization and system validation. No additional approval challenge is required.

Examples: editing an authorized banner, changing display order, updating approved content, or creating a draft campaign.

### 4.2 Verified

Require fresh step-up authentication (such as OTP or another approved second factor) **and** independent system validation before execution.

Examples: changing sensitive tenant payment settings, rotating an integration credential, or changing sensitive account/security configuration.

OTP proves control of an authentication factor; it does not grant permission. System validation must independently re-check authorization, scope, policy version, request integrity, risk controls, and operation invariants.

### 4.3 Delegated approval

Create an approval request for an authorized higher-level person or group. The request is not executed until the required approval workflow completes.

Examples: changing a platform-wide default payment provider, requesting a privileged access increase, or changing a protected platform security policy.

The approver must hold a specific approval permission in the relevant scope. A generic administrator role is not sufficient.

### 4.4 Execution-mode rules

- Execution mode is configurable for each applicable subject/group, action, resource, and scope.
- A more restrictive applicable policy must not be weakened by a lower-level override.
- Policy resolution must be deterministic and auditable.
- Verified and delegated requests must bind approval to an immutable operation snapshot or cryptographic digest of its parameters.
- Any material parameter change invalidates prior verification/approval.
- Re-check authorization and current policy immediately before execution.
- Expired, revoked, stale, or already-consumed challenges/approvals cannot execute.
- Use idempotency and concurrency controls to prevent duplicate execution.
- Requester/approver separation is required for designated sensitive operations.
- Some root security operations are non-delegable and cannot be enabled through ordinary policy configuration.

## 5. Delegation and privilege management

Delegation is itself a protected action with its own permissions and execution policy.

A delegator may grant only permissions and scopes that their own valid delegation authority explicitly allows. Delegation must not permit privilege escalation or bypass of higher-level Deny/guardrail policies.

Required controls:

- No self-escalation.
- No granting permissions outside the delegator's authority or scope.
- Explicit permission to grant, revoke, and manage group membership.
- Explicit permission to delegate onward; delegation depth and chain length are bounded.
- Expiration and immediate revocation.
- Optional restrictions on target subjects, resources, actions, and time windows.
- Separation of duties for sensitive combinations.
- Full audit of grant, change, approval, use, and revocation.
- Re-evaluation of the full delegation chain before privileged execution.

Developer, DevOps, Tenant owner, group manager, and ordinary users are not implicitly all-powerful. Their capabilities are determined by scoped policies. A protected root security boundary must prevent ordinary policy administrators from disabling foundational security and audit controls. Emergency break-glass access, if implemented, must be time-limited, strongly authenticated, independently audited, and reviewed.

## 6. Target capability catalogue — ownership is distributed

The following subsections describe desired capabilities, not an implemented central Platform Control Center module. Each capability must be assigned to its owning domain/PCC before implementation. Commerce-specific items belong to the relevant PCCCommerce owner; platform traffic/security items belong to their dedicated platform owner; module lifecycle belongs to Central PCC. The tenant owner may self-manage only the capabilities explicitly exposed by the owning module under its own policy and platform guardrails.

### 6.1 Campaigns and marketing

- Create, edit, schedule, pause, publish, and retire campaigns.
- Configure coupon promotions for all eligible customers, a group/segment, or a specific user.
- Target campaigns using registered customer patterns and eligibility conditions.
- Configure first-visit, first-purchase, repeat-purchase, dormant-customer, VIP, and other supported scenarios.
- Define start/end times, usage limits, display frequency, budget/discount caps, and campaign priority.
- Preview and simulate targeting before publication.
- Measure impressions, clicks, claims, redemptions, and conversion where supported.

**Coupon boundary:** PCC configures campaign targeting and presentation. Coupon remains responsible for coupon issuance, validity, eligibility enforcement, redemption limits, and discount calculation. Displaying a coupon does not itself authorize redemption.

### 6.2 Website experience and content

- Manage banners, hero sections, sliders, display order, and scheduled content.
- Configure supported themes, colors, logos, and seasonal experiences.
- Schedule event/holiday themes and automatic return to the previous configuration.
- Configure welcome messages and first-visit experiences.
- Target presentation to eligible segments or individuals.
- Configure supported responsive presentation options.

### 6.3 Audience and personalization

- Define reusable groups/segments using approved attributes and behavioral patterns.
- Target experiences and campaigns by segment, eligibility, and context.
- Apply frequency caps, cooldowns, exclusions, and priority rules.
- Respect consent, privacy, and communication preferences.
- Avoid using sensitive attributes or opaque profiling without a valid legal and product basis.

### 6.4 AI and bot management

- Enable/disable supported AI features.
- Select from platform-approved providers and models.
- Configure fallback models, usage limits, budgets, and tenant-level quotas.
- Control which modules, tools, and actions an AI agent may access.
- Configure bot behavior and permitted capabilities.
- Treat each bot/AI agent as a Subject with explicit scoped permissions and execution modes.
- Require additional controls for AI-initiated sensitive actions; AI must not grant itself permissions or approve its own privileged actions.

### 6.5 Secrets and provider credentials

- Support tenant-owned provider credentials where the product permits.
- Store credentials through a dedicated secret-management boundary (for example, an approved secret vault/KMS-backed design), not ordinary configuration documents.
- Never return secret values after storage; expose only safe metadata and connection status.
- Separate tenant credentials from platform infrastructure secrets.
- Restrict secret creation, rotation, reveal/use, and deletion with distinct permissions and stronger execution policies.
- Platform signing keys, JWT secrets, database credentials, encryption root keys, and deployment secrets remain outside tenant-editable settings.

### 6.6 Security and operational configuration

Tenant-manageable settings may include bounded session duration, supported OTP policies, login controls, and tenant-level usage limits, within platform-defined minimums and maximums.

Privileged operator settings may include approved throttling profiles, anti-abuse controls, capacity limits, provider connectivity, and selected operational parameters.

These must not become a generic ENV editor. Classify settings as:

1. **Tenant Runtime Settings:** safe, validated, bounded settings that can change without deployment.
2. **Privileged Operational Settings:** restricted operator settings with stronger approval, audit, and operational validation.
3. **Deployment Secrets / Immutable Infrastructure:** environment and secret-manager values that are not editable through the tenant control panel.

Network topology, CORS trust boundaries, database connection strings, root cryptographic keys, JWT signing secrets, and deployment-level infrastructure must not be exposed as ordinary tenant settings.

### 6.7 Business configuration

Examples include site identity, locale, timezone, currency display, tax/shipping policy parameters, minimum order thresholds, payment-provider selection, notification preferences, return-policy parameters, and supported checkout behavior.

Payment and notification modules retain their domain invariants and execution. EPCC configures supported choices and policy parameters through contracts.

### 6.8 Seller governance and risk policies

Support configurable indicators and policy responses such as:

- Return/cancellation rates over a defined time window and minimum sample size.
- Verified complaints and product-delivery mismatches.
- Unusual listing, pricing, discount, or account activity.
- Requests for additional evidence or human review.
- Temporary limits on new product publication or selected seller actions.
- Temporary removal of a storefront from public listing where policy and due process permit.

Keep separate concepts for risk indicators/score, investigation status, and enforcement action. A risk signal is not proof of wrongdoing. Actions must be proportionate, explainable, reversible where possible, time-bounded, auditable, and appealable. Severe actions should require human review or an explicit high-assurance approval policy.

### 6.9 Workflow and automation

Provide a constrained rule/workflow builder for supported events, conditions, delays, approvals, and actions. Examples include abandoned-cart reminders, low-stock alerts, seller-document reminders, review-case creation, campaign expiry, and notifications after policy changes.

Do not execute arbitrary tenant-supplied code. Workflows require validation, bounded execution, idempotency, retry/recovery behavior, loop prevention, resource quotas, and explicit permissions for each action.

### 6.10 Analytics and configuration health

Provide reports for campaign performance, configuration changes, workflow executions, policy decisions, approval latency, and risk actions. Explain why a setting was not applied or an operation was denied without leaking protected policy details.

Configuration health should detect invalid, conflicting, stale, expired, or unsupported settings.

## 7. Runtime configuration lifecycle

Typed configuration lifecycle primitives may be shared as technical infrastructure, but each configuration family remains owned and authorized by its domain PCC. This does not imply a shared domain-policy engine. The owning configuration service should provide:

1. A typed configuration registry with stable keys, owner module, schema, validation, sensitivity, supported scopes, default, bounds, and allowed execution modes.
2. Tenant-safe configuration storage and resolution.
3. A documented resolution strategy per setting family (inherit, merge, replace, restrictive intersection, or explicit override).
4. Schema validation and compatibility checks before activation.
5. Draft, preview, simulation, approval, scheduled activation, and publication states as applicable.
6. Immutable version history and actor/reason metadata.
7. Atomic publication of configuration snapshots.
8. Cache invalidation/version propagation across application replicas.
9. Rollback to a previously valid version.
10. Effective-configuration inspection and safe diagnostics.

Not every setting should use one universal precedence rule. Security guardrails must be restrictive and non-overridable by tenant settings. Presentation settings may support tenant/group/individual overrides. Each configuration family must declare its resolution strategy.

## 8. Approval workflow and audit

For Verified and Delegated modes, support:

- Unique request ID and idempotency key.
- Requester, tenant, subject, action, resource, scope, and parameter snapshot.
- Policy and configuration versions used at request time.
- Expiry, cancellation, revocation, and status transitions.
- Authorized approver resolution and separation-of-duties rules.
- OTP/step-up challenge binding where applicable.
- Revalidation immediately before execution.
- Durable execution outcome and recovery state.
- Append-only audit evidence with correlation IDs.

Audit evidence should capture who requested, who approved/rejected, what changed, why, when, which policy/version applied, and the execution result. Sensitive values and secret material must never be written into ordinary audit payloads.

## 9. Security, atomicity, and concurrency principles

- Default Deny and fail-closed authorization.
- Strong tenant isolation at query, resource, cache, event, and storage boundaries.
- Server-side authorization on every protected operation.
- Policy versioning and prompt invalidation of stale decisions.
- Atomic configuration publication; no partially applied multi-setting update.
- Optimistic concurrency/version checks for concurrent edits.
- Idempotent approval and execution handling.
- Bounded queues, backpressure, quotas, and retry policies.
- No trust in stale JWT claims for sensitive authorization decisions.
- Secret isolation and least-privilege service identities.
- Immutable/auditable security-sensitive history.
- Policy simulation and explainable decisions.
- Security tests for scope confusion, privilege escalation, stale cache, race conditions, replay, and cross-tenant access.

Cross-system actions (for example, database changes plus provider/API calls) cannot be assumed to be one database transaction. Use durable state transitions, outbox/recovery, and compensating actions where appropriate.

## 10. Implementation sequence

The previous EPCC-00 through EPCC-24 mission identifiers are retired as an execution order because they imply a single broad EPCC implementation stream and do not reflect the current module/Gateway dependencies.

Use [PCC Implementation Roadmap](./PCC-Implementation-Roadmap.md) as the authoritative staged order. Its key dependency chain is:

1. Architecture and documentation reconciliation.
2. Shared Gateway contract primitives and conformance standards (not a global router or a separate PCC Gateway).
3. User module stabilization together with its mandatory User Gateway.
4. Completion and acceptance of PCCUsers as the User module's PCC, with authorized external PCCUsers operations exposed through User Gateway (no separate PCCUsers Gateway).
5. General backend modules (EventAudit, Traffic Control, database protection, Monitoring and other shared guards), each with its own PCC and Gateway.
6. Commerce module inventory; complete each ready or incomplete module together with its own PCC and Gateway.
7. O-GMCPDE and PCC-GMCPDE, using participating module Gateways for chained, parallel and collectively approved workflows.
8. Remaining specialized PCCCommerce capabilities, including UI/UX, personalization, AI and Bot governance.
9. Central PCC lifecycle governance.
10. O-CMC/O-CMCPA, O-PaaP, management API routes, UI integration and platform acceptance.

This order is a dependency-based planning baseline and may evolve only through a documented architecture decision. It does not authorize implementation, migration, branch synchronization or production deployment.

## 11. Acceptance criteria

A PCC capability is not considered accepted merely because a settings screen or route exists. Acceptance requires:

- Every manageable operation has a registered action, resource, scope, authorization policy, and execution-mode resolution.
- No tenant can read or change another tenant's settings or resources.
- Allow/Deny and execution-mode resolution are deterministic and tested.
- Delegation cannot escalate privileges or bypass protected guardrails.
- Verified and Delegated requests are bound to exact parameters and revalidated before execution.
- Configuration changes are validated, versioned, atomic, auditable, and recoverable.
- Secrets are isolated from ordinary configuration and audit data.
- Existing business modules retain their invariants and are integrated through explicit contracts.
- Risk actions are explainable, proportionate, and reviewable.
- Tests cover adversarial access, tenant isolation, concurrency, stale cache, replay, partial failure, and recovery.
- Production readiness is assessed separately from CI success.

## 12. Current status and non-goals

**Current status: capability design only, with one partial PCC implementation.** PCCUsers is the only specialized PCC with a codebase on the current development branch, and it remains incomplete and not stable or production-accepted. Other specialized PCCs and Central PCC are not implemented as executable PCC modules. Shared EventAudit, Shared Traffic Control and Shared Monitoring have separate infrastructure code; they must not be counted as PCC implementations. The User and commerce modules also have mixed maturity and require explicit stabilization/acceptance.

This document does not authorize:
- Production deployment or tenant cutover.
- Real AWS resource provisioning or secret migration.
- Broad changes to existing consumer modules before audit and contract approval.
- Treating the existing User Role/Level model as a complete authorization engine.
- Treating current throttling, monitoring, or event infrastructure as universal enforcement for PCC.

Implementation must follow the staged dependencies in [PCC Implementation Roadmap](./PCC-Implementation-Roadmap.md), beginning with architecture/evidence reconciliation and Gateway foundations. Each stage requires focused code review, meaningful independent tests and explicit acceptance. Do not weaken, skip or suppress tests to obtain a green CI result.
