# PCC Roadmap — Architecture & Mission Plan

> **Status: Architecture and planning reference.** This document preserves the original broad EPCC architecture and mission plan as the shared PCC roadmap. EPCC is now the Enterprise level of the PCC standard, not a separate standard. The level-specific capability boundaries are defined in [NPCC](./NPCC.md), [BPCC](./BPCC.md), and [EPCC](./EPCC.md). This roadmap does not claim that the listed modules, UI, policies, integrations, or runtime behavior have already been implemented.

## 1. Purpose and product value

EPCC is the self-service control plane intended to let each O-API customer (site owner / Tenant owner) configure and operate the supported behavior of their own commerce site without repeatedly requesting developer intervention.

It combines two distinct but coordinated capabilities:

- **Access Control:** determines who may request which action, on which resource, within which scope, and under which conditions.
- **Platform Control:** defines configurable site behavior, business policies, campaigns, automation, integrations, and operational settings.

The distinction is fundamental: Access Control answers **who may do it?**; Platform Control answers **what should the platform do?** A setting or feature is not automatically owned by the platform owner or a developer. Every operation must have an explicit authorization and execution policy.

This self-service capability is expected to improve O-API's appeal to API buyers by reducing ongoing customization and support dependency, enabling tenant autonomy, and making the platform easier to operate. This is a product opportunity, not a proven acquisition or conversion result.

## 2. Architectural boundaries

EPCC is a product-level capability, not a reason to create one oversized module. Its domains should remain independently bounded and communicate through stable contracts.

| Domain | Responsibility |
|---|---|
| User | Owns user identity, credentials, and profile data (including the user's Full Name). |
| Access Control | Owns permissions, policies, scopes, groups, assignments, delegation, authorization decisions, and execution-mode assignments. |
| Platform Control Center (PCC) | Owns tenant-configurable platform behavior, configuration registry, campaigns, experience settings, workflows, and operational configuration within allowed boundaries. |
| Policy & Risk Engine | Evaluates configurable business/risk conditions and produces policy decisions or recommendations. |
| Approval Workflow | Manages requests requiring an authorized higher-level approver. |
| Runtime Configuration Engine | Validates, versions, resolves, publishes, distributes, and rolls back supported runtime settings. |
| Existing business modules | Remain owners of their business invariants and execution. PCC configures them through contracts; it must not duplicate their business logic. |

User remains the source of truth for identity, credentials, and profile data. PCCUsers, as the User-focused access-control capability within PCC, owns user access policy and governance, including Role and Level definitions and assignments, permissions, scopes, and authorization decisions. It consumes User identity through stable contracts and must not own or mutate User's identity or profile data.

Coupon, Payment, Notification, Seller, EPS, Auth, Bots/AI, and other business modules remain owners of their domain behavior. EPCC provides authorized configuration and policy orchestration through explicit integration contracts.

## 3. Universal authorization model

Every manageable operation must be evaluated using a common decision context:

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

## 6. Platform Control Center capabilities

The tenant owner should be able to self-manage supported site behavior within platform guardrails. Each operation in these areas must use the same Allow/Deny and execution-mode model; capabilities are not reserved by default for owners or developers.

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

The Runtime Configuration Engine should provide:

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

## 10. Suggested mission plan

The following are planning identifiers, not implementation claims. Their exact boundaries may be adjusted after repository audit.

| ID | Mission | Expected result |
|---|---|---|
| EPCC-00 | Repository and domain audit | Current User/Auth/Shared contracts, module map, risks, and integration points |
| EPCC-01 | Architecture and contracts | Domain boundaries, identity contract, policy vocabulary, configuration registry contract |
| EPCC-02 | User Role/Level hardening | User-owned Role/Level invariants and safe identity contract |
| EPCC-03 | Authorization core | Subject/Action/Resource/Scope model, Allow/Deny, deterministic evaluation |
| EPCC-04 | Groups and assignments | Group membership, scoped grants/restrictions, individual/resource assignments |
| EPCC-05 | Delegation engine | Bounded grant authority, expiry, revocation, delegation chain |
| EPCC-06 | Execution policy engine | Immediate, Verified, Delegated modes and per-scope assignment |
| EPCC-07 | OTP/step-up verification | Challenge binding, expiry, attempts, replay protection |
| EPCC-08 | Approval workflow | Approver resolution, approval state machine, revalidation, separation of duties |
| EPCC-09 | Audit and policy explainability | Durable audit evidence and decision explanations |
| EPCC-10 | Runtime configuration foundation | Typed registry, validation, versioning, resolution, atomic publication, rollback |
| EPCC-11 | Tenant self-service configuration | Tenant settings and safe operator/tenant boundary |
| EPCC-12 | Campaign and audience | Campaign scheduling, segments, targeting, frequency controls |
| EPCC-13 | Experience management | Banners, themes, first-visit experience |
| EPCC-14 | Coupon integration | Contract-based campaign/coupon integration |
| EPCC-15 | AI and bot governance | Provider/model settings, secret boundary, agent permissions |
| EPCC-16 | Security/operations settings | Bounded runtime controls and privileged operator controls |
| EPCC-17 | Business configuration | Payment, notification, checkout and other supported business settings |
| EPCC-18 | Policy and seller risk | Risk indicators, review workflows, proportionate enforcement |
| EPCC-19 | Workflow automation | Constrained rule builder, bounded and recoverable execution |
| EPCC-20 | Analytics and health | Reports, configuration health, audit exploration |
| EPCC-21 | Consumer integration | Gradual integration with ready modules such as User, Seller Application, and EPS |
| EPCC-22 | Security and acceptance | Independent, adversarial, concurrency, fault, and end-to-end acceptance |
| EPCC-23 | Privileged Identity & Trust Boundary | Independently issued, scoped, expiring/revocable cryptographic privileged credentials; no privilege from database Role/Level/Permission edits alone; independent issuance, dual control, and audit |
| EPCC-24 | Trusted Device & Session Security | Platform-wide device registration/trust and session lifecycle for all users, with EPCC-configurable risk-based profiles and mandatory stronger, non-weakenable controls for privileged accounts |

Recommended order is audit/design first, then the authorization and runtime-configuration foundations (including the privileged identity trust boundary and platform-wide device/session security), then feature families, then gradual consumer integration. Trusted Device & Session Security applies to every user; EPCC may configure risk-based profiles, but platform guardrails must enforce a stricter minimum for privileged identities and must not allow tenant-level weakening. Avoid implementing all feature families in one large branch or changing unrelated business modules before their contracts are understood.

## 11. Acceptance criteria

EPCC is not considered complete merely because a settings screen exists. Acceptance requires:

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

**Current status: In development — architecture/scope definition only.** The EPCC design is being documented before implementation. No claim is made that an EPCC module, control-panel UI, policy engine, workflow engine, runtime configuration engine, or listed integrations currently exist.

This document does not authorize:
- Production deployment or tenant cutover.
- Real AWS resource provisioning or secret migration.
- Broad changes to existing consumer modules before audit and contract approval.
- Treating the existing User Role/Level model as a complete authorization engine.
- Treating current throttling, monitoring, or event infrastructure as universal enforcement for EPCC.

Implementation must begin with EPCC-00 against the current repository state. Each mission should have focused code review, independent tests, and explicit acceptance. Do not weaken or skip tests to obtain a green CI result.
