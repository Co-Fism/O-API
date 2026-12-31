# O-MDIDCM — Managing the Disruption or Intentional Disconnection of Critical Modules

> **Status: approved architectural direction / documentation only / implementation deferred.**
>
> This document defines a platform resilience capability. It does not claim O-MDIDCM, module health classification, controlled disconnection, authentication failover, local trust, or emergency access is implemented. No runtime behavior or configuration is changed.

## 1. Purpose and scope

O-MDIDCM defines how O-API identifies, evaluates, governs, contains, and recovers from disruption, degradation, suspension, or intentional disconnection of a critical module or dependency.

Its goal is not to keep every feature available at any cost. Its goal is to preserve the safest useful platform behavior without silently weakening security, corrupting state, violating module ownership, or producing false success.

It covers:

- **Unplanned disruption:** crash, process unavailability, network partition, dependency outage, resource exhaustion, failed health checks, invalid configuration, trust/key failure, or indeterminate state.
- **Intentional disconnection:** planned disablement, maintenance, suspension, retirement, replacement, isolation, security containment, or operator-directed shutdown.

A timeout, connection refusal, missing response, or failed health probe is not proof that a module was intentionally disabled. Lifecycle intent and observed health must remain separate.

## 2. Architectural placement and ownership

O-MDIDCM is a capability governed by Central PCC / O-CMC. It is not a new domain owner, universal request router, or replacement for specialized PCCs.

- **Central PCC / O-CMC:** owns the platform module registry, lifecycle governance, declared criticality, dependency graph, impact analysis, authorization/approval of lifecycle actions, and platform-level O-MDIDCM control process.
- **O-PaaP:** governs who may define, change, approve, override, activate, or retire O-MDIDCM policies. Higher-order constraints cannot be overridden by lower-level policies.
- **Owning module:** remains authoritative for its domain state, invariants, commands, data, and truthful operation outcomes. O-MDIDCM cannot write directly to its repositories or claim its work completed.
- **Specialized PCC:** continues to own its policy domain. O-MDIDCM coordinates platform response but cannot rewrite or bypass specialized PCC decisions.
- **Module Gateway:** remains the formal inbound integration boundary where applicable. O-MDIDCM is not a consumer bypass path.
- **Shared infrastructure:** may provide health signals, event/audit transport, correlation, idempotency, and observability, but does not become the authority for module business state.

O-MDIDCM uses explicit, versioned module manifests and lifecycle contracts. It must not infer criticality or dependencies from folder names, import graphs alone, or transient observations.

## 3. Criticality and dependency model

Each registered module/dependency should declare under authorized governance:

- Criticality tier and rationale.
- Required, optional, conditional, and replaceable dependencies.
- Capabilities affected by disruption.
- Capabilities allowed to continue in a degraded mode.
- Security-sensitive capabilities that must fail closed.
- In-flight work and durable state that must be drained, preserved, reconciled, or cancelled.
- Recovery prerequisites and compatibility constraints.
- Owner, operational contact, recovery authority, and approval class.
- Health signals and their freshness/authority requirements.

Criticality is contextual. A module may be critical to one workflow and optional to another. Evaluate affected capabilities and dependency paths, not merely whether the whole backend is online.

A module's declared optionality cannot override mandatory security or integrity dependencies.

## 4. State model

Lifecycle intent must remain separate from observed health and trust.

| Dimension | Example states | Meaning |
|---|---|---|
| Lifecycle intent | enabled, maintenance, draining, suspended, intentionally disconnected, retiring | What authorized governance intends |
| Observed health | healthy, degraded, unavailable, unhealthy, unknown | What trusted observations support |
| Trust state | trusted, degraded-trust, revoked, unknown | Whether identity, keys, contracts, and evidence remain trusted |
| Operational mode | normal, degraded, restricted, isolated, recovery | What behavior is currently permitted |

These dimensions must not collapse into one boolean enabled flag. Unknown is meaningful: if the system cannot establish whether a critical dependency is trustworthy or available, it must not assume the permissive interpretation.

Health signals require source identity, observation time, freshness limits, correlation, and anti-replay/anti-spoofing controls. A stale healthy signal cannot override a current authenticated failure or revocation.

## 5. Disruption and disconnection lifecycle

### 5.1 Unplanned disruption

1. Observe a failure or degraded signal from an authorized source.
2. Correlate signals and evaluate freshness; distinguish transient observations from sustained conditions where the contract permits.
3. Classify the affected module, dependency path, and impacted capabilities.
4. Evaluate trust and security implications independently from availability.
5. Select only a pre-authorized response: continue, degrade, restrict, isolate, or fail closed.
6. Protect in-flight operations using the owning module's declared semantics; never fabricate completion.
7. Record the decision, evidence, policy version, affected capabilities, and correlation identifiers.
8. Reassess recovery signals and verify before restoring normal operation.

Automated responses may operate only within a pre-approved policy envelope. High-impact actions such as disabling a critical module, revoking trust roots, or granting emergency privileged access require the defined authorization and approval process.

### 5.2 Intentional disconnection

A planned disconnection is a governed workflow, not a direct boolean toggle:

1. Request with reason, scope, target, requested window, and requester identity.
2. Authenticate and authorize the requester under O-PaaP and Central PCC policy.
3. Build dependency and impact analysis, including downstream capabilities, security controls, in-flight work, queued events, data durability, and recovery consequences.
4. Classify consequences and determine whether the action is allowed, needs additional approval, or is prohibited.
5. Produce an execution plan with drain, pause, redirect, checkpoint, reconciliation, isolation, and rollback/recovery steps as applicable.
6. Obtain required approvals. The requester must not self-approve where separation of duties is required.
7. Execute in bounded stages and verify each authoritative outcome.
8. Record terminal status and evidence. Partial failure enters a defined safe recovery state, not a false success state.
9. Reconnect only after compatibility, trust, data, and dependency checks pass.

Disabling a critical module must be rejected when the resulting state violates mandatory platform security, data integrity, or an unmitigated critical dependency. The system should explain the blocking consequence and safe alternatives.

### 5.3 Recovery and reconnection

Recovery is not simply a process restart or successful health probe. It requires, as applicable:

- Verified module identity and trusted artifact/configuration.
- Compatible contract and schema versions.
- Valid credentials, keys, certificates, and trust state.
- Reconciliation of in-flight and uncertain operations.
- Outbox/inbox and event-consumer recovery without duplicate business effects.
- Data integrity and checkpoint verification.
- Re-establishment of dependencies and Gateway contracts.
- Controlled traffic admission or staged capability re-enablement.
- Post-recovery audit and evidence.

A revoked key, device, identity, or trust relationship must not become valid merely because the module reconnects.

## 6. Permitted operational responses

O-MDIDCM selects explicit modes rather than silently bypassing failed dependencies:

- **Continue:** capability remains safe and all mandatory preconditions are met.
- **Degrade:** only pre-approved non-sensitive capabilities remain available.
- **Restrict:** reduce operation scope, authority, rate, or affected feature set.
- **Isolate:** block affected module/dependency communication while preserving evidence and safe boundaries.
- **Fail closed:** reject operations whose required security, integrity, or authorization proof cannot be established.
- **Recover:** execute explicit reconciliation and re-enablement.

A degraded mode must define entry conditions, allowed and denied operations, maximum duration where applicable, monitoring, exit conditions, and audit evidence. No generic fallback may lower assurance or broaden authority.

## 7. Authentication resilience as a critical-module case

Auth is a critical dependency for selected authentication journeys. Its disruption must never become authentication bypass. This section records the target direction for the future Auth-behind-User-Gateway architecture; it is not an implementation claim.

### 7.1 Ownership

- **User:** owns login orchestration and continuation, credentials/password lifecycle, login challenges, sessions, and final access-token issuance.
- **Auth:** owns OTP mechanics only: purpose-bound request/issue, delivery, verification, and consumption.
- **PCCUsers:** owns account control and access governance, including role, level, permission, scope, and applicable assurance requirements.
- **Central PCC / O-CMC:** provides governed module lifecycle state and the trusted distinction between intentionally disabled Auth and observed disruption.
- **O-PaaP:** governs whether fallback is permitted and under which assurance and approval constraints.

The User Gateway is the formal external entry point for User operations. Internal User-to-Auth and User-to-PCCUsers calls use explicit internal contracts and do not loop through the User Gateway.

### 7.2 Auth state must not be inferred from an error

The system distinguishes:

1. Auth enabled and healthy.
2. Auth enabled but degraded/unavailable.
3. Auth intentionally disabled through an authorized lifecycle action.
4. Auth state unknown or trust-compromised.

A timeout, Redis outage, network error, invalid response, stale health signal, or failed dependency must never be interpreted as intentional Auth disablement. Unknown or trust-compromised states fail closed for operations requiring Auth proof.

If Auth is enabled and healthy, its required path remains mandatory. Fallback cannot silently replace a healthy required OTP flow. If Auth is disrupted, only explicitly approved fallback methods may be considered. If Auth is intentionally disabled, a configured no-Auth operating profile may apply, but it still requires real authentication.

### 7.3 Account-class fallback policy

| Account class | Normal path | Approved fallback direction | Privileged outcome |
|---|---|---|---|
| Ordinary User | Configured normal authentication, which may use OTP without a password | Separately approved method suitable for the account; do not require a password for an account that has none | No privileged elevation |
| Administrator | Required privileged login flow | usernamePass only for no-Auth fallback; never phonePass or emailPass | Restricted/degraded session unless independent emergency trust is verified |
| Seller | Privileged flow comparable to administrator flow | Same class of governed fallback as administrators; no ordinary-user shortcut | Restricted/degraded seller session unless seller-specific independent emergency trust is verified |

The ordinary-user experience intentionally avoids forcing every user to create or maintain a password. Absence of a password is not an authentication failure and must not trigger an automatic password-creation requirement. If no approved method is available for that account, the operation is rejected or deferred; authentication is never skipped.

For administrators, phonePass and emailPass must not be accepted as substitutes in the no-Auth fallback. The approved fallback credential path is usernamePass, subject to account policy and all other checks.

Sellers follow a privileged flow comparable to administrators, but seller authority and emergency trust remain separate from administrator authority. A seller must never obtain administrative capabilities through a shared emergency mechanism.

### 7.4 Degraded privileged sessions

An administrator or seller entering through a fallback path without required OTP/Auth assurance receives a **degraded privileged session**, not a normal fully trusted privileged session.

The resulting token/session must carry server-derived authentication method, assurance level, fallback reason/state, policy version, and relevant expiry/restriction metadata. Client-supplied claims are never authoritative.

PCCUsers and the owning module enforce restrictions at the operation boundary, not merely by hiding sensitive UI controls. Sensitive administrative or seller operations are denied until the required independent proof and policy conditions are satisfied.

Fallback must not:
- Lower the account's required assurance silently.
- Grant sensitive management actions because the login endpoint returned success.
- Convert a degraded session into a full session solely by refreshing a token.
- Bypass account suspension, role/level, permission, scope, delegation, or separation-of-duties controls.
- Reuse an OTP result, challenge, or token issued for a different purpose.

### 7.5 Independent local emergency trust for privileged accounts

For approved administrators, and separately for approved sellers where product policy requires it, a future local trust mechanism may allow secure emergency authentication when Auth/OTP is unavailable.

The local agent produces cryptographic proof of possession, not a bearer token that directly grants backend access. The backend verifies the proof and issues the final User-owned session/token.

Target flow:

1. Account and device are enrolled and approved before an incident.
2. A protected private key is generated or provisioned into a suitable device-backed secure key store (for example TPM or Secure Enclave where available). The private key is not exportable through ordinary application interfaces.
3. Backend issues a fresh, single-use, short-lived, purpose-bound challenge.
4. Local agent signs the challenge and required context.
5. Backend verifies signature, key status, device binding, challenge freshness, replay protection, account binding, and revocation state.
6. User verifies current account credentials and login context.
7. PCCUsers evaluates account control and the exact authority requested.
8. User issues a full session only when independent emergency proof and every required policy check succeed.

This mechanism must be enrolled, tested, recoverable, and revocable before an incident. First-time enrollment during an outage is not an acceptable emergency path.

A full emergency session grants no authority beyond the administrator's currently valid Role/Level/Permission/Scope and cannot bypass account suspension or higher-order policy. Seller emergency trust must be seller-specific and must not confer administrative authority.

Required controls include key rotation, device revocation, account recovery, lost-device handling, rate limiting, attempt limits, challenge binding, replay prevention, audit evidence, incident alerts, and emergency shutdown. The exact cryptographic protocol, hardware requirements, enrollment ceremony, and recovery design require a later security design and review; they are not specified as implemented here.

### 7.6 Failover invariants

- **Authentication failure must never become authentication bypass.**
- A healthy, enabled Auth path cannot be bypassed by fallback.
- Failure detection cannot itself grant authority or change lifecycle intent.
- No-Auth mode still requires an approved, independently verifiable authentication method.
- Ordinary users are not forced to have passwords solely for resilience.
- Administrator fallback without independent emergency proof is restricted.
- Seller fallback without independent seller emergency proof is restricted.
- Full emergency privilege requires fresh cryptographic proof verified by the backend and current PCCUsers authorization.
- User alone issues the final session/token; local agents never mint accepted backend access tokens.
- Revocation and account-control decisions remain effective during degraded operation.
- Every fallback, denial, elevation, revocation, and recovery transition is auditable.

## 8. Policy and evidence requirements

Every O-MDIDCM decision should produce a durable, correlated record containing, as appropriate:

- Decision and workflow identifiers.
- Module/dependency identity and declared version.
- Lifecycle intent and observed health/trust states.
- Evidence source, freshness, and verification outcome.
- Affected capabilities and dependency/impact graph version.
- Policy versions and applicable authorization decision references.
- Requester, approver, executor, and separation-of-duties evidence.
- Chosen response mode and rejected alternatives.
- In-flight work disposition and reconciliation references.
- Start/end timestamps, terminal state, and recovery evidence.

Audit records must avoid secrets, raw OTP values, private keys, bearer tokens, and unnecessary personal data. Audit availability failure follows the platform's defined security policy; it must not silently downgrade a high-impact operation to unaudited execution.

## 9. Threats and mandatory protections

| Threat | Required protection |
|---|---|
| False outage signal triggers fallback | Authenticated, fresh health/lifecycle evidence; fail closed on unknown |
| Attacker blocks Auth to weaken login | No automatic assurance downgrade; fallback policy and independent proof |
| Stale healthy signal masks compromise | Freshness, source authentication, revocation propagation |
| Replay of local emergency proof | Single-use nonce/challenge, short expiry, purpose and context binding |
| Stolen or copied local key | Non-exportable device-backed key where supported, device binding, revocation |
| Seller emergency path grants admin power | Separate seller trust, scopes, and authorization policy |
| Critical module disabled despite dependency | Impact analysis, approval, consequence gates, safe shutdown plan |
| Partial shutdown/recovery falsely marked successful | Step-level authoritative outcomes, reconciliation, terminal evidence |
| Module reconnects with incompatible/untrusted state | Contract, artifact, key, data, and dependency verification |
| Audit/monitoring outage conceals high-impact action | Explicit audit-dependency policy; fail closed for operations requiring evidence |

## 10. Non-goals and prohibited interpretations

O-MDIDCM is not:
- A mechanism to make every module optional.
- A global fallback router or replacement for module Gateways.
- A permission engine replacing PCCUsers or specialized PCCs.
- A license to bypass mandatory authentication, authorization, integrity, or audit.
- A way to force-disable a critical dependency without consequence analysis.
- A claim that all operations can safely continue during every outage.
- A runtime implementation or production acceptance statement.

## 11. Deferred implementation roadmap

Implementation is explicitly **not started** and must not begin merely because this architecture document exists.

When prioritized later, work should proceed through reviewed stages:

1. **Architecture and inventory:** identify critical modules, capabilities, dependencies, owners, lifecycle contracts, and trust boundaries.
2. **Policy model:** define criticality, health/trust evidence, allowed degraded modes, approvals, and O-PaaP constraints.
3. **Impact and planning engine:** produce explainable dependency impact, safe-disconnection plans, and blocked-action reasons.
4. **Lifecycle orchestration:** implement controlled drain, pause, isolate, disconnect, recovery, and reconnection with idempotency and authoritative outcomes.
5. **Authentication resilience design:** finalize account-class policy, assurance semantics, restricted sessions, and Auth lifecycle integration.
6. **Local emergency trust security design:** threat model, enrollment, key protection, challenge protocol, revocation, recovery, and independent security review.
7. **Verification:** unit, integration, failure-injection, replay, race, recovery, security, audit, and end-to-end tests with no skipped mandatory coverage.
8. **Operational acceptance:** controlled drills, observability, runbooks, recovery objectives, access review, and explicit approval before activation.

No stage may claim implementation acceptance based only on documentation, successful compilation, or green CI. Runtime enablement requires separate approval and operational evidence.

## 12. Current decision record

- O-MDIDCM is an approved architectural capability under Central PCC / O-CMC governance.
- Its scope includes both unplanned disruption and intentional disconnection of critical modules.
- Authentication resilience is a concrete O-MDIDCM use case, not the entirety of O-MDIDCM.
- The account-class and privileged fallback directions in Section 7 are part of the target architecture.
- Local emergency trust is a future independently reviewed security capability.
- **Implementation is deferred. No code, runtime configuration, authentication behavior, module registration, or emergency access path is authorized by this decision.**
