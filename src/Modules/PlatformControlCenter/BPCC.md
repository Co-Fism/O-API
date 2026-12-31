# BPCC — Better Platform Control Center

> **Level:** B — Better
>
> **Purpose:** BPCC extends the Normal PCC foundation with finer-grained governance, more flexible policy configuration, advanced tenant self-service, and broader automation and operational insight.
>
> **Status:** Architecture and capability definition. This document does not claim that all listed capabilities are implemented or production-ready.

## 1. Target users

BPCC is intended for organizations that need more detailed control than the Normal level:

- **Platform administrators and governance operators** — define more granular access and operational policies across permitted platform scopes.
- **Tenant owners and advanced site administrators** — configure richer site behavior, campaigns, audience segments, integrations, and workflows within platform guardrails.
- **Developers, DevOps, and authorized technical operators** — manage advanced integrations, controlled operational profiles, and technical policies within assigned authority.
- **Department or group managers with delegated authority** — manage approved group-level access and workflows without receiving unrestricted platform privileges.

Support personnel, customers/buyers, and general end users continue to use their dedicated interfaces, not the PCC management interface by default. Their activities may be governed by PCC policies, but they are not ordinary PCC operators.

## 2. Included foundation

BPCC includes **all NPCC capabilities and mandatory security requirements**. The capabilities below are additions to that foundation.

- [NPCC — Normal Platform Control Center](./NPCC.md)
- [PCC overview](./PCC.md)

## 3. BPCC additional capability scope

### 3.1 Advanced identity and access governance

- **Granular permissions**
  <small>Separate permissions by action, resource, module, and scope instead of relying only on broad predefined roles.</small>
- **Groups and group-based assignments**
  <small>Organize authorized identities into groups and apply scoped grants or restrictions consistently.</small>
- **Individual and resource-specific exceptions**
  <small>Define narrowly bounded exceptions for a person or a specific resource, with audit and expiry where appropriate.</small>
- **Advanced scope hierarchy**
  <small>Manage platform, tenant, module, group, individual, and resource scopes with deterministic policy resolution.</small>
- **Conditional access policies**
  <small>Use supported context such as time, resource state, authentication strength, and risk signals when evaluating access.</small>
- **Bounded delegation**
  <small>Allow an authorized actor to delegate only permissions and scopes they are explicitly allowed to delegate, with expiry and revocation.</small>

### 3.2 Advanced action execution policies

- **Per-subject, group, action, and resource execution policies**
  <small>Choose Immediate, Verified, or Delegated mode using more detailed policy conditions.</small>
- **Risk- and context-aware execution rules**
  <small>Require stronger verification or approval when registered risk or context conditions apply.</small>
- **Advanced approval routing**
  <small>Resolve approvers through authorized groups and scoped rules rather than a single fixed approver.</small>
- **Requester/approver separation for designated operations**
  <small>Prevent the same identity from requesting and approving sensitive operations when policy requires separation.</small>
- **Policy decision explanations**
  <small>Provide authorized operators with a safe explanation of the policy outcome without exposing protected policy data.</small>

### 3.3 Advanced runtime configuration

- **Layered configuration**
  <small>Support controlled platform, tenant, group, and resource configuration where the setting schema permits it.</small>
- **Scheduled configuration activation**
  <small>Schedule a validated configuration version to become active at an approved time.</small>
- **Draft and preview**
  <small>Prepare and inspect changes before publishing them to runtime.</small>
- **Advanced configuration lifecycle**
  <small>Support richer state transitions, compatibility checks, and controlled publication for supported settings.</small>
- **Effective configuration inspection**
  <small>Show the resolved setting and its applicable source/version to authorized operators.</small>

### 3.4 Advanced tenant governance

- **Tenant-specific policy profiles**
  <small>Apply approved policy profiles to different tenant categories or operational needs.</small>
- **Advanced quotas and usage limits**
  <small>Configure bounded resource and usage limits with appropriate enforcement and audit.</small>
- **Tenant risk indicators**
  <small>Use registered operational signals to trigger review or additional controls without treating a signal as proof of wrongdoing.</small>

### 3.5 Advanced audit and operational reporting

- **Advanced audit filtering and reporting**
  <small>Combine event categories, actors, scopes, outcomes, and time ranges for investigations.</small>
- **Policy decision reports**
  <small>Review Allow/Deny and execution-mode outcomes with relevant policy versions.</small>
- **Approval and workflow metrics**
  <small>Measure approval latency, pending requests, execution outcomes, and workflow reliability.</small>
- **Administrative behavior analysis**
  <small>Identify unusual management patterns for review, without automatically treating anomalies as violations.</small>

### 3.6 Advanced module and integration governance

- **Advanced provider and integration management**
  <small>Configure supported providers, fallback options, and connection behavior within platform-approved boundaries.</small>
- **Service-level access policies**
  <small>Restrict service identities and module integrations to explicit actions and scopes.</small>
- **Cross-module policy coordination**
  <small>Coordinate supported policies across modules while preserving each module's ownership of its business invariants.</small>

### 3.7 Advanced session and security profiles

BPCC may govern advanced session/login requirements and risk thresholds; User remains the owner and executor of User session, challenge and token lifecycle. Step-up verification mechanics are provided by Auth OTP contracts where applicable, while User orchestrates the workflow.

- **Configurable security profiles**
  <small>Apply approved security profiles to defined user or tenant categories without weakening mandatory platform minimums.</small>
- **Advanced login and session controls**
  <small>Configure stronger session and login rules within platform-enforced bounds.</small>
- **Anomaly indicators for access activity**
  <small>Use supported signals to trigger review, step-up verification, or other policy-defined responses.</small>

### 3.8 Advanced campaigns and marketing

- **Segment-targeted campaigns**
  <small>Target campaigns to registered customer groups or eligible segments.</small>
- **Behavior-based targeting**
  <small>Use approved customer patterns such as first purchase, repeat purchase, inactivity, or VIP status.</small>
- **Campaign frequency and exclusion rules**
  <small>Set cooldowns, frequency caps, and audience exclusions to avoid excessive or conflicting campaigns.</small>
- **Campaign preview and targeting simulation**
  <small>Inspect the expected audience and targeting result before publication where supported.</small>
- **Advanced campaign performance reports**
  <small>Analyze impressions, claims, redemptions, and conversion when the underlying modules provide reliable events.</small>

### 3.9 Advanced website experience and audience personalization

- **Segment-specific experience**
  <small>Present approved content, themes, and experiences to defined audience segments.</small>
- **First-visit and returning-user scenarios**
  <small>Configure supported welcome and return experiences without bypassing consent or privacy rules.</small>
- **Reusable audience segments**
  <small>Define segments using approved attributes and behavioral signals.</small>
- **Frequency caps and audience exclusions**
  <small>Limit repeated presentation and exclude audiences according to configured rules.</small>

### 3.10 Advanced AI and Bot governance

- **Provider and model selection**
  <small>Select from platform-approved AI providers and models, including configured fallback options.</small>
- **Tenant quotas and budgets**
  <small>Set usage limits and budgets per tenant or supported AI capability.</small>
- **Tool and module permissions**
  <small>Define which approved tools, modules, and actions an AI agent or bot may access.</small>
- **Agent execution policies**
  <small>Apply Immediate, Verified, or Delegated execution rules to supported agent actions.</small>
- **AI/Bot usage reporting**
  <small>Review usage, quota consumption, and permitted action outcomes.</small>

### 3.11 Advanced secrets and credentials management

- **Credential rotation workflows**
  <small>Rotate tenant-owned integration credentials through an approved secret-management boundary.</small>
- **Credential lifecycle policies**
  <small>Define expiry, rotation reminders, revocation, and safe connection-status reporting.</small>
- **Temporary secret-use permissions**
  <small>Restrict which authorized service or operator may use a credential and for what purpose.</small>

### 3.12 Advanced security and operational settings

- **Approved throttling profiles**
  <small>Choose from bounded rate-limit and throttling profiles rather than editing unrestricted infrastructure settings.</small>
- **Advanced anti-abuse configuration**
  <small>Adjust supported protective controls within platform-enforced minimums.</small>
- **Privileged operational settings**
  <small>Expose selected operational parameters only to authorized operators with stronger audit and execution policies.</small>

### 3.13 Advanced business configuration

- **Advanced payment and shipping options**
  <small>Configure supported provider choices and business parameters while Payment and Shipping domains retain validation and execution.</small>
- **Advanced checkout behavior**
  <small>Adjust supported checkout options without bypassing order, payment, or pricing invariants.</small>
- **Extended business policy parameters**
  <small>Manage supported tax, return, notification, and order thresholds within validated bounds.</small>

### 3.14 Seller governance and risk

- **Seller risk indicators**
  <small>Track supported indicators such as cancellation/return patterns, verified complaints, and unusual listing activity.</small>
- **Review case creation**
  <small>Create a review case when configured risk conditions are met.</small>
- **Proportionate temporary restrictions**
  <small>Apply bounded restrictions to selected seller actions when authorized policy permits, with audit and review.</small>
- **Evidence and human-review requests**
  <small>Request additional evidence or human assessment rather than treating a risk score as proof.</small>

### 3.15 Workflow and automation

- **Conditional workflows**
  <small>Build constrained workflows from registered events, conditions, delays, approvals, and permitted actions.</small>
- **Scheduled and delayed actions**
  <small>Run approved actions at a defined time or after a bounded delay.</small>
- **Multi-step automation**
  <small>Coordinate multiple approved steps with explicit permissions for each action.</small>
- **Retry and recovery controls**
  <small>Handle transient failures safely using bounded retries, idempotency, and recoverable states.</small>
- **Workflow execution reporting**
  <small>Inspect workflow runs, failures, and outcomes.</small>

## 4. Mandatory security boundary

All NPCC security requirements remain mandatory. BPCC must not weaken tenant isolation, Default Deny, least privilege, audit, secret isolation, atomicity, idempotency, or fail-closed behavior. More flexible configuration never means unrestricted configuration.

## 5. Relationship to other PCC levels

- [PCC overview](./PCC.md)
- [NPCC — Normal Platform Control Center](./NPCC.md)
- [EPCC — Enterprise Platform Control Center](./EPCC.md)
- [PCC Roadmap](./PCC-Roadmap.md)

EPCC includes all NPCC and BPCC capabilities and adds the enterprise capabilities defined in EPCC.md.

## 6. Implementation boundary

This document defines intended BPCC scope, not implementation status. Each capability must be verified against code, tests, integration contracts, and operational acceptance before being described as implemented or production-ready.
