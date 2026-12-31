# NPCC — Normal Platform Control Center

> **Level:** N — Normal
>
> **Purpose:** The mandatory foundational level of the PCC standard. NPCC gives authorized administrators and developers the essential controls to operate a commerce platform safely, manage supported settings, and review important activity without requiring enterprise-grade governance features.
>
> **Status:** Architecture and capability definition. This document does not claim that all listed capabilities are implemented or production-ready.

## 1. Target users

NPCC is intended for these administrative and technical audiences:

- **Platform administrators** — manage platform-wide settings and controls explicitly assigned to their authority.
- **Tenant / site owners and administrators** — configure and operate their own tenant within platform-defined limits.
- **Developers and authorized technical operators** — manage approved integrations, technical settings, diagnostics, and operational tasks within their assigned scope.

**Not direct NPCC users:** Support personnel, customers/buyers, and general end users use their own dedicated interfaces and workflows. They do not receive the PCC management interface by default. Any exceptional support privilege must be explicitly granted, narrowly scoped, time-bounded where appropriate, and audited.

Being an administrator or developer does not automatically grant unrestricted access. Every action remains subject to authorization, scope, and execution policy.

## 2. NPCC capability scope

NPCC provides the essential control surface. The following capabilities form its baseline.

### 2.1 Identity and access

- **Basic role-based access control (RBAC)**
  <small>Assign and revoke predefined roles; a role grants only the permissions explicitly associated with it.</small>
- **Administrator and developer account status management**
  <small>Enable or disable eligible management identities without taking ownership of the User identity and account lifecycle.</small>
- **Subject, Action, Resource, and Scope context**
  <small>Evaluate each protected request against the actor, requested action, target resource, and authorized boundary.</small>
- **Allow / Deny authorization with Default Deny**
  <small>Requests without a valid applicable permission are denied; explicit security restrictions cannot be bypassed by a UI control.</small>
- **Tenant and resource isolation**
  <small>Prevent an identity from accessing another tenant's data or resources through trusted server-side ownership checks.</small>
- **Least-privilege access**
  <small>Do not assume that every administrator or developer is all-powerful.</small>

### 2.2 Action execution policy

- **Immediate execution**
  <small>Run an operation after ordinary authorization and domain validation when no additional verification or approval is required.</small>
- **Verified execution**
  <small>Require fresh OTP or another approved step-up verification, followed by independent system validation; verification alone never grants permission.</small>
- **Delegated approval**
  <small>Route an operation to an authorized higher-level approver and do not execute it until approval is complete.</small>
- **Basic execution-mode assignment**
  <small>Assign one of the three modes to supported operations using the applicable basic policy context.</small>
- **Pre-execution authorization and policy revalidation**
  <small>Re-check current authority and policy before a sensitive operation is committed.</small>

### 2.3 Platform and tenant configuration

- **General platform configuration**
  <small>Manage registered platform settings that are explicitly exposed for administrative control.</small>
- **Tenant runtime settings**
  <small>Allow a tenant owner to configure supported settings only inside platform-defined schemas, bounds, and guardrails.</small>
- **Feature enablement controls**
  <small>Enable or disable features that the tenant is entitled and authorized to manage.</small>
- **Configuration validation and version history**
  <small>Reject invalid values and retain the version and actor associated with important changes.</small>
- **Atomic configuration publication**
  <small>Apply a configuration change as a complete valid update rather than exposing a partially applied state.</small>
- **Rollback and recovery**
  <small>Restore a previous valid configuration version when a change causes an operational problem.</small>

### 2.4 Tenant governance

- **Tenant status management**
  <small>View and manage tenant operational status within the actor's platform or tenant scope.</small>
- **Tenant-scoped administration**
  <small>Keep tenant administrators within their own tenant boundary.</small>
- **Basic usage and resource limits**
  <small>Apply platform-defined baseline quotas and limits where supported.</small>

### 2.5 Audit and activity

- **Administrative activity history**
  <small>Record important management actions, including actor, time, target, scope, and outcome.</small>
- **Configuration change history**
  <small>Record who changed a setting, what changed, and which configuration version was produced.</small>
- **Sensitive-operation audit**
  <small>Retain evidence of verification, approval, execution, and failure for protected operations.</small>
- **Basic audit search and filtering**
  <small>Allow authorized operators to find relevant events without exposing secrets or unrelated tenant data.</small>

### 2.6 Module and integration visibility

- **Module status overview**
  <small>Show the operational status of registered modules and supported integrations.</small>
- **Supported module settings**
  <small>Expose only configuration contracts registered by the owning module; PCC does not take over its business logic.</small>
- **Basic integration configuration**
  <small>Manage permitted connection options while keeping credentials in a dedicated secret boundary.</small>

### 2.7 Session and baseline security

Session policies are defined by the applicable PCC level, but User owns session creation, validation, expiry execution, JWT issuance and revocation. PCC policy does not create a parallel session store or token lifecycle.

- **Session expiry and forced logout**
  <small>Apply baseline session lifecycle controls and revoke sessions when authorized.</small>
- **Failed-login protection**
  <small>Apply mandatory limits and controls against repeated failed authentication attempts.</small>
- **Step-up verification for sensitive operations**
  <small>Require additional authentication strength when the operation policy demands it.</small>
- **Security event recording**
  <small>Record important suspicious or security-relevant events for review.</small>
- **Platform-wide baseline device and session protections**
  <small>Apply mandatory protections to all users; privileged identities may receive stricter controls at higher PCC levels.</small>

### 2.8 Approval management

- **Approval request creation and tracking**
  <small>Create a traceable request for operations assigned to Delegated mode.</small>
- **Authorized approval or rejection**
  <small>Only an identity with the specific approval authority for the relevant scope may decide the request.</small>
- **Decision reason and expiry**
  <small>Record the decision rationale and prevent expired requests from being executed.</small>
- **Requester and approver identity**
  <small>Retain who requested and who approved or rejected the operation.</small>

## 3. Mandatory technical baseline

The following are required in NPCC and remain mandatory in BPCC and EPCC:

- Tenant isolation and server-side authorization.
- Default Deny, least privilege, and fail-closed behavior for protected operations.
- Policy versioning and revalidation before sensitive execution.
- Audit trail for privileged actions and important configuration changes.
- Atomic configuration publication and concurrency control.
- Idempotency and replay protection for sensitive requests.
- Secret isolation; secrets must not be stored as ordinary editable configuration.
- Rollback, recovery, and safe failure behavior.
- Human approval whenever the operation policy requires it.
- Protection against privilege escalation and cross-tenant access.

These are not premium features and cannot be disabled by a tenant or by selecting NPCC.

## 4. Explicit boundaries

NPCC does not include advanced group/permission composition, complex delegation chains, enterprise policy simulation, advanced risk analytics, or sophisticated multi-stage governance workflows. Those are incremental capabilities of BPCC and EPCC.

PCC governs access and supported configuration; the owning business module remains responsible for its domain rules and execution. For example, PCC may expose campaign settings, but the Coupon module still validates coupon eligibility and redemption.

## 5. Relationship to other PCC levels

- [PCC overview](./PCC.md)
- [BPCC — Better Platform Control Center](./BPCC.md)
- [EPCC — Enterprise Platform Control Center](./EPCC.md)
- [PCC Roadmap](./PCC-Roadmap.md)

BPCC includes all NPCC capabilities and adds its own advanced capabilities. EPCC includes NPCC and BPCC and adds enterprise governance.

## 6. Implementation boundary

This document defines intended NPCC scope, not implementation status. Each capability must be verified against code, tests, integration contracts, and operational acceptance before being described as implemented or production-ready.
