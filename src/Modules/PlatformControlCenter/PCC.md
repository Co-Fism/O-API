# PCC — Platform Control Center

> **Standard overview**
>
> **PCC** is the Platform Control Center standard of O-API. It defines the administrative control plane through which authorized administrators and developers govern platform behavior, access policies, operational configuration, and supported integrations.
>
> **Status:** Architecture and product definition. This document defines the standard and its intended boundaries; it does not claim that the complete PCC module, control panel, policy engine, or all integrations are implemented or production-ready.

## 1. What is PCC?

PCC (Platform Control Center) is O-API's standard for module-owned policy, configuration and governance capabilities across the platform. Each module owns its specialized PCC; Central PCC separately governs platform module lifecycle and dependency relationships.

It provides a controlled way to manage the platform rather than relying on scattered settings, direct database changes, manual intervention, or developer changes for every operational adjustment.

PCC coordinates two related concerns:

- **Governance and access:** who may perform an operation, on which resource and scope, under what conditions, and with what level of verification or approval.
- **Platform configuration and operation:** which supported behaviors, business settings, campaigns, workflows, integrations, and operational options are enabled and how they are configured.

These concerns must remain distinct. Authorization determines whether an actor may request an operation; execution policy determines whether it can run immediately, requires additional verification, or needs approval; the owning business module remains responsible for validating and executing its domain operation.

PCC is a standard and control boundary, not a replacement for the platform's business modules.

## 2. Why does O-API have PCC?

PCC exists to make O-API governable, configurable, and scalable as a reusable backend platform.

Its intended goals are to:

- **Reduce routine developer dependency:** authorized administrators can manage supported settings without requesting a code change for every adjustment.
- **Provide consistent governance:** access, scope, verification, approval, and audit rules follow a common model instead of being implemented differently in each feature.
- **Preserve security boundaries:** sensitive actions are controlled by explicit policies and cannot become available merely because a user can see a setting.
- **Support controlled customization:** each tenant can configure permitted parts of its own platform without weakening mandatory platform guardrails.
- **Make operations traceable:** important configuration and privileged actions can be versioned, reviewed, audited, and recovered.
- **Enable modular growth:** every module exposes its supported domain and PCC capabilities through its own Gateway, without transferring ownership of its business logic or policy family to a central engine.
- **Support different product needs:** the Normal, Better, and Enterprise levels provide a staged capability model while retaining the mandatory security baseline.

The objective is not to turn PCC into an unrestricted settings panel. Every exposed capability must have an owner, a defined contract, validation rules, authorization, scope, and an execution policy.

## 3. Target users and audience boundary

PCC is intended for **administrative and development roles**, not for every person who uses a commerce site.

| Audience | PCC access | Intended responsibility |
|---|---|---|
| Platform administrators | Yes, according to assigned authority | Govern platform-wide settings, protected policies, and operational controls within their scope. |
| Tenant/site administrators and owners | Yes, within tenant scope and platform guardrails | Configure and operate the supported behavior of their own site or tenant. |
| Developers and authorized technical operators | Yes, according to assigned authority | Manage permitted technical configuration, integrations, diagnostics, and development/operational tasks. |
| Support personnel | No direct PCC interface by default | Use their own dedicated support interface and workflows. Any exceptional privileged access must be explicitly granted, scoped, and audited rather than assumed from the Support role. |
| Customers/buyers | No PCC access | Use customer-facing experiences and their own dedicated account interfaces. |
| General end users | No PCC access | Use the public or authenticated product experience and their own dedicated interfaces. |

The phrase **administrators and developers** describes the intended audience category; it does not mean every administrator or developer receives unrestricted access. Permissions, scopes, delegation, and execution requirements determine the actual capabilities of each identity.

Support staff, customers, and general users do not receive the PCC management interface as their normal workspace. Their needs belong to dedicated interfaces and workflows. PCC may govern the configuration or policy of those experiences, but it does not replace them.

## 4. PCC levels

PCC is one standard with three cumulative levels:

| Level | Name | Position |
|---|---|---|
| **N** | Normal Platform Control Center (**NPCC**) | Foundational PCC capability. |
| **B** | Better Platform Control Center (**BPCC**) | Expanded capability set that includes the Normal level. |
| **E** | Enterprise Platform Control Center (**EPCC**) | Advanced enterprise capability set that includes both Better and Normal. |

The level names are package/standard levels, not separate standards. **NPCC, BPCC, and EPCC are the three levels of PCC.**

Each level is documented separately:

- [NPCC — Normal Platform Control Center](./NPCC.md)
- [BPCC — Better Platform Control Center](./BPCC.md)
- [EPCC — Enterprise Platform Control Center](./EPCC.md)
- [PCC Roadmap — target capability catalogue](./PCC-Roadmap.md)
- [PCC Implementation Roadmap — staged dependency order](./PCC-Implementation-Roadmap.md)

The detailed capability boundaries, policies, and acceptance expectations belong in those level documents. A higher level is cumulative: it includes the lower-level capabilities and adds its own capabilities.

### Mandatory security baseline

The foundational security requirements of PCC apply to every level and every package. They are not optional paid features and cannot be disabled by tenant configuration or by selecting a lower level. Higher levels may add stronger governance, finer controls, broader assurance, and more advanced operational capabilities; they must not imply that lower levels are insecure.

## 5. Architectural boundaries

PCC coordinates supported policy and configuration within the bounded context of its owning module. Every O-API module has its own specialized PCC and dedicated Gateway as mandatory parts of the module. The PCC is directly integrated with its own module through internal contracts; the Gateway is the only external entry point for other modules that need either the module's domain capabilities or its PCC capabilities. PCC must not absorb another module's business logic or data ownership.

| Area | Ownership boundary |
|---|---|
| Identity and account lifecycle | User owns identity/profile, credentials, login orchestration, sessions and token lifecycle; Auth provides OTP mechanics only. Other modules use User Gateway for User capabilities. |
| Authorization | The owning module's PCC owns its policy evaluation, scopes, assignments, delegation and authorization decisions; external consumers enter through that module's Gateway. |
| Platform configuration | PCC governs registered, supported configuration and its lifecycle. |
| Business rules and execution | The relevant business module owns its invariants, validation, and execution; its PCC cannot govern capabilities the module does not implement. |
| AI and Bots | O-AI and O-BOTS retain their own capabilities; PCC governs whether and how their supported features may be used. |
| Audit and events | Shared audit/event infrastructure provides the relevant durable evidence and integration contracts. |

For example, PCC may configure campaign targeting or whether a coupon feature is available. The Coupon domain must still validate coupon eligibility, limits, and redemption. PCC must not duplicate or bypass those rules.

## 6. Shared principles

The following principles are foundational to PCC design across its levels:

- Explicit authorization and default-deny behavior for protected operations.
- Strong tenant and scope isolation.
- Separation of authorization from execution/approval policy.
- Least privilege and bounded delegation; no implicit all-powerful administrator or developer role.
- Mandatory platform security guardrails that tenant settings cannot weaken.
- Validated, typed, versioned configuration with a defined owner and scope.
- Atomic configuration publication and concurrency-safe updates.
- Idempotent handling of sensitive requests and executions.
- Revalidation of authorization and policy before sensitive execution.
- Auditability of privileged actions and important configuration changes.
- Secret isolation; credentials must not be stored as ordinary editable configuration.
- Safe failure, recovery, and rollback behavior.
- Human approval where the operation's risk or policy requires it.

The exact implementation and capability depth may vary by level, but these foundational boundaries must remain intact.

## 7. Status and implementation boundary

As of 2026-12-31 on `SuperFauther/UPCC-System` at merge commit `9b11df10f98f95024ef12eb3fc04868d8c287305`, PCCUsers is the only specialized PCC with a dedicated codebase, and that implementation is partial, incomplete and not stable or production-accepted. Other specialized PCCs and Central PCC are not implemented as executable PCC modules. Shared EventAudit, Traffic Control and Monitoring code exists separately under `src/Shared`; shared infrastructure must not be counted as a PCC implementation. The User module is not yet at the stability level required to accept PCCUsers.

This document describes the PCC standard and intended product architecture. It is not evidence that every PCC capability is implemented.

The level-specific documents describe the intended scope of NPCC, BPCC, and EPCC. Implementation status must be assessed separately against actual code, tests, integrations, and operational acceptance. Documentation, a planned mission, or a passing isolated test must not be represented as proof of a complete or production-ready PCC.

