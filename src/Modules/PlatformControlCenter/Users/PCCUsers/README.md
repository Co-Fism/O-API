# PCCUsers — NPCC User Governance Core

## Mission

PCCUsers is the user-governance control plane of PCC. NPCC is the mandatory, secure foundation; BPCC and EPCC add capabilities on top of it. The tier describes the capabilities enabled for a PCC installation, never the authority or rank of an individual user.

The User/Auth modules remain responsible for identity, credentials, authentication, verification, sessions and JWT issuance. PCCUsers owns the governance model: account control state, role and level assignments, permissions, scopes, tags used by policy, and the authorization decisions built from them after the coordinated migration.

## Authority boundaries

- **User/Auth:** who the person is; credential and authentication lifecycle; session and token issuance/revocation.
- **PCCUsers:** what the person may do; role/level/permission assignments; access scopes; user control status and governance policies.
- **Seller module:** seller application, eligibility, approval and seller-role lifecycle. PCCUsers does not replace the seller business workflow.
- **PCC installation profile:** selected PCC standard tier (N/B/E) and its enabled capabilities. This is installation-level data, not a per-user field.
- **Domain modules:** own their business rules and enforce the applicable domain constraints. PCC policy configures governance; it does not take over domain execution.

## NPCC core principles

1. **Every user is governed.** Customer, seller, support, admin, developer, bot and other account classes may have controlled role/level/permission/tag assignments. Their management paths and eligible actors differ.
2. **Role, Level and Permission are separate dimensions.**
   - Role describes the account's platform responsibility/category.
   - Level describes authority/capability within an applicable role or governance domain.
   - Permission identifies an exact action, optionally constrained by resource and scope.
3. **No custom Role or Level creation in NPCC.** NPCC provides managed predefined definitions. Custom Role and Level definition is a BPCC/EPCC capability. Assignment of predefined definitions remains available where policy permits.
4. **Permission assignment is policy-controlled.** Authorized administrators may manage permissions for users within their granted subject classes, resource scopes and permission ceilings. No actor may grant a permission they do not possess authority to delegate.
5. **Tags are not permissions.** Tags classify users and may be inputs to an explicit policy. A tag alone never grants access.
6. **Seller lifecycle remains in Seller module.** Seller approval/activation can establish the Seller role through the Seller workflow. PCCUsers then governs the seller's access profile, level, tags, scoped permissions and account-control policies.
7. **Admin appointment is Owner-controlled by default.** The Owner may appoint/promote an account to Admin. The Owner may delegate a narrowly scoped admin-appointment capability to selected administrators through an explicit policy, if the active PCC tier and security invariants permit it.
8. **Admin access and Admin Level are separately governed.** Designated administrators may manage specified admin permissions or levels only within their own delegation ceiling. This does not grant them the ability to appoint an Owner, modify their own authority, or exceed the policy ceiling.
9. **Policies are configurable, not hard-coded business assumptions.** The Owner may define which administrators can manage which user classes, roles, levels, tags, permissions and scopes. Policy changes are themselves privileged actions and must be authorized, validated and audited.
10. **No self-escalation.** An actor cannot increase their own role, level, permissions, scopes, delegation ceiling or control status. Self-related changes requiring exceptional handling must use independent approval and cannot be self-approved.
11. **Fail closed.** Missing policy, invalid scope, unavailable authorization dependencies, ambiguous subject/resource context or failed policy evaluation must not produce an allow decision.
12. **Security invariants are outside tier feature switches.** No PCC tier or Owner-defined policy may disable server-side authorization, self-escalation protection, scope isolation, privileged-action audit, token/session revocation requirements or default-deny behavior.

## Delegation and policy model

Delegation is an explicit authority, not an implication of an administrator's title. A delegation policy must constrain at least:

- actor or eligible actor group;
- operation(s) that may be delegated/performed;
- target user classes or roles;
- resource/tenant scope;
- assignable permission set and maximum authority ceiling;
- whether the operation requires one or more independent approvals;
- validity window and revocation conditions.

Examples:

- Owner allows Admin A to appoint Admins, but only up to a specified Admin Level and without Owner-level powers.
- Owner allows Admin B to manage seller permissions and tags, but not seller approval or admin accounts.
- Owner allows Admin C to assign a particular tag to a defined seller segment; the tag does not itself grant permissions unless a separate policy references it.

A policy editor must validate the resulting policy against the actor's own authority, installation tier capabilities, protected roles/levels and mandatory security invariants. Policies cannot create a delegation cycle or let an administrator indirectly grant themselves more authority.

## N/B/E capability boundary

| Capability | NPCC (N) | BPCC (B) | EPCC (E) |
|---|---|---|---|
| Predefined Roles and Levels | Yes | Yes | Yes |
| Assign/manage predefined Roles and Levels within policy | Yes | Yes | Yes |
| Create custom Roles | No | Yes | Yes |
| Create custom Levels | No | Yes | Yes |
| Permission management | Basic and constrained | Advanced | Full/advanced |
| Per-user scoped access assignment | Basic | Advanced | Advanced |
| Mandatory security invariants | Always enforced | Always enforced | Always enforced |

Tier changes are installation-level, privileged configuration changes, never a self-service user upgrade. Downgrade must not silently delete higher-tier data; unsupported definitions or policies should be disabled/quarantined with their history retained.

## Data ownership and migration

The existing User schema currently contains legacy role, status and level fields. They remain the compatibility source until all reads/writes and authorization consumers are migrated. Do not create competing authoritative values during the transition.

The target ownership is:

- User/Auth: identity, credentials, authentication, verification, sessions and token lifecycle.
- PCCUsers: role, level, permission, scope, tags, account-control status, delegation and access policies.
- PCC installation profile: N/B/E standard tier and enabled capabilities.

Legacy JWT role/level claims may remain temporarily for compatibility, but they must not be trusted as the final authorization source after PCC enforcement is enabled. Existing guards and cross-module consumers must be migrated with compatibility adapters, regression tests and token/session revocation.

## Audit requirements

Every privileged change records actor, subject, operation, before/after state, reason, applicable scope, policy/delegation reference, timestamp, approval references and correlation ID. Never store passwords, OTPs, bearer tokens, refresh tokens or secret material in PCC event payloads.

The PCCUsers event journal records aggregate evolution; it does not replace Shared/EventAudit.

## Current implementation status

Implemented in this branch:
- per-user PCC registry and registration event foundation;
- idempotent user registration integration in the currently wired User/Auth creation paths;
- installation-level PCCStandardProfile schema for N/B/E;
- separation of PCC standard tier from individual user registry records.

Not yet implemented:
- role/level/permission/tag assignment models and policy engine;
- delegation ceilings and independent approvals;
- full coverage of every user creation path;
- authoritative account-control status migration;
- JWT/Guard compatibility enforcement and cross-module consumer migration;
- migration of existing per-user controlTier data from pcc_user_registry;
- comprehensive security and integration tests.

This foundation is not yet a production-ready authorization system. Do not remove legacy guards or trust PCCUsers as the sole authorization source until the migration and enforcement work is verified end-to-end.
