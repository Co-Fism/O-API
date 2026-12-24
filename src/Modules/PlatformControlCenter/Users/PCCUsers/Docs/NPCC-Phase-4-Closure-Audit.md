# NPCC Phase 4 — Closure Audit

**Audit date:** 2026-12-24  
**Audited branch:** `feature/pcc-users-phase-4-completion`  
**Code reviewed through:** `bbcb047735e1166db002ce92ff8baf37bcb0666d`  
**Related PR:** [#70 — PCCUsers Phase 4.4](https://github.com/Co-Fism/O-API/pull/70)  
**Dependency:** [#69 — SellerApplication separation](https://github.com/Co-Fism/O-API/pull/69)

## Executive decision

**Phase 4 implementation is ready for final CI acceptance.** It is not yet marked accepted until fresh Full CI and PCC Users Domain CI both pass on the same final head with no required test skips.

The implementation now covers:
- 4.1 canonical NPCC Role/Level catalog;
- 4.2 Role/Level assignment and revocation lifecycle;
- 4.3 strict authority hierarchy and separate Admin appointment/Admin Level controls;
- 4.4 atomic Permission/Scope grants, scoped capability construction, separate Scope Management Authority, catalog validation, effective access profile and fail-closed integration.

The trusted first-Owner bootstrap has a documented architecture disposition. Its deployment-specific signer/identity adapter and operational rehearsal remain a separate pre-production platform-initialization gate. This is not a reason to fabricate an Owner or weaken the PCCUsers domain with a fake system actor.

## Phase assessment

| Area | Implementation | Test coverage | Status |
|---|---|---|---|
| 4.1 — NPCC Role/Level catalog | Canonical immutable IDs, role/level ownership, rank, assignability, protected definitions and idempotent seeding. | Domain, catalog, Mongo persistence and drift tests. | **Complete** |
| 4.2 — Assignment lifecycle | Role/Level assign/revoke, target and definition scope, idempotency, expected version, rank ceilings, ownership and transactional profile/outbox/receipt updates. | Domain, use-case, concurrency, persistence and lifecycle tests. | **Complete** |
| 4.3 — Authority hierarchy | Strict higher-than-target checks across active/scheduled Role and Level assignments; Admin appointment separated from Admin Level management. | Positive, negative, self-escalation and hierarchy regression tests. | **Complete** |
| 4.4 — Permission/Scope integration | Atomic Permission Grants, consistent Role/Direct/Policy matching, active catalog validation, scoped capability mapping, explicit Scope Management Authority, effective profile and fail-closed legacy handling. | Factory, domain security, scope isolation, expiry, seeder, Mongo catalog and persistence tests. | **Complete in implementation; final CI acceptance pending** |

## F4-01 — Capability construction

<badge color="success">Resolved in code</badge>

`PCC_USER_CAPABILITY_PERMISSION_MAP` defines the canonical mapping between each `AuthorityCapabilities` flag and its required NPCC Permission code/resource family.

`PCCActorContextFactory` now:
- resolves only active Role/Level assignments and active account-control state;
- validates Permission grants against active catalog definitions and resource matching;
- derives capability flags only from matching canonical Permission grants;
- keeps the Permission Grant's exact Scope attached to the capability;
- does not infer authority from Role/Level names, JWT claims, legacy User fields or caller-provided capability flags.

Domain operations call `hasCapability(capability, targetScope)`; the corresponding Permission Grant must contain that target Scope. A boolean capability without a matching scoped Permission Grant cannot authorize the operation.

Internal initial USER/CUSTOMER provisioning actors now carry only their fixed, target-scoped provisioning Permission Grants. The Mongo profile-provisioning actor similarly carries the fixed profile-provisioning grant. No generic privileged caller-ID actor was introduced.

Tests cover valid capability grants, wrong target scope, missing/inactive catalog entries, resource mismatch, inactive account, profile/control version mismatch and expired assignments.

## F4-02 — Scope Management Authority

<badge color="success">Resolved in code</badge>

The previous implicit expansion of all Permission Grant scopes into the `AuthorityCeiling.scopes` set has been removed.

Scope Management Authority now comes only from explicit, resource-family-specific permissions:
- `pcc.users.scope.manage.users`
- `pcc.users.scope.manage.roles`
- `pcc.users.scope.manage.levels`
- `pcc.users.scope.manage.permissions`
- `pcc.users.scope.manage.access-policies`
- `pcc.users.scope.manage.delegations`
- `pcc.users.scope.manage.user-groups`

The factory maps only these explicit codes into the managed-scope set. An ordinary operation Permission such as `pcc.users.account-status.change` or `orders.read` can authorize its own operation but cannot confer authority to manage that Scope.

Scope-management permissions are resource-family-bound and delegable only as exact Permission/Scope pairs; grantor ceilings and scope containment remain mandatory. No permission/scope cross-product is created.

Regression tests prove:
- an ordinary Permission Grant does not grant `canManage`;
- a Scope Management Grant for one resource family cannot manage another;
- capability Permission and Scope must match the target;
- expired Scope Management assignments do not remain effective.

## NPCC Permission catalog

`NPCC_STANDARD_PERMISSIONS` defines the canonical Permission entries required by the capability map and Scope Management model.

`NPCCStandardPermissionCatalogSeeder` is separate from the Role/Level seeder. It:
- requires a trusted ActorContext with scoped catalog-management and system-permission authority where applicable;
- seeds definitions only, never User/Role assignments;
- is idempotent;
- fails closed on immutable catalog drift;
- is registered in `PCCUsersModule`.

Unit and Mongo integration tests cover first seed, idempotent replay, catalog drift and no-overwrite behavior.

## F4-03 — Trusted bootstrap / root of trust

<badge color="warning">Design disposition complete; operational gate remains</badge>

The first Owner must never be synthesized from a caller ID, JWT Role claim, environment variable, ordinary registration flow or fabricated system ActorContext.

The accepted architecture is documented in [NPCC Trusted Bootstrap and Root of Trust](./NPCC-Trusted-Bootstrap-Root-of-Trust.md). It specifies:
- offline Ed25519 signing and a deployment-pinned public trust anchor;
- a short-lived, audience-bound, single-use signed envelope for an already existing User identity;
- immutable `NPCC_OWNER_V1` profile, with no arbitrary caller-supplied grants;
- unique nonce/global bootstrap receipt, transaction and majority write concern;
- atomic catalog seeding, Owner profile/Role/Level/Permission/Scope assignments and audit/outbox;
- replay, concurrency, unknown-commit and recovery behavior;
- no HTTP endpoint and no automatic bootstrap.

**Disposition:** the catalog and domain seeding primitives are implemented; the offline signing ceremony, deployment-specific identity-verification adapter, one-time receipt/transaction runner and production rehearsal are platform initialization/operational acceptance work. They must be completed before production bootstrap or `ENFORCE` cutover. No production bootstrap is claimed here.

## F4-04 — CI matrix

<badge color="success">Workflow correction verified; final-head run pending</badge>

The CI workflow now includes `feature/pcc-users-*` in PR filters and mandatory matrix conditions. The dedicated PCCUsers workflow also runs for PRs targeting `main` and PCCUsers feature branches.

The previous Full CI run **51446072299** on SHA `2792ad249de787424ef008b6233ae27c93eee777` completed successfully, and its job-step report confirmed all 52 main steps completed successfully, including:
- required Enterprise Product/Seller Application suite verification;
- Enterprise Product domain;
- Seller Application domain/security/OTP/recovery;
- Seller Application live HTTP E2E and dependency connectivity.

The previous dedicated PCCUsers run **51446072322** on the same SHA passed **196 tests, 0 failed, 0 skipped**, including persistence index audit.

Those are historical workflow-condition evidence, not final-head acceptance. Fresh Full CI and PCCUsers Domain CI are required on the final code/documentation head. The final PCCUsers suite must include the new capability, Scope Management, Permission catalog unit and Mongo integration tests. No tests may be skipped, weakened or removed to obtain a green result.

## Explicitly outside Phase 4

- User Gateway implementation and User Gateway stabilization.
- PCCUser Gateway Management (after User Gateway).
- Full reusable Permission decision engine, advanced Scope hierarchy/composition, policy precedence/conflict framework, full Delegation lifecycle and UserGroup lifecycle. These belong to Phase 5.
- SellerApplication business eligibility, review and approval workflow. SellerApplication remains a separate module; PCCUsers governs only future User access changes through the official User Gateway.
- Deployment-specific root bootstrap runner and production operational rehearsal.
- Production legacy migration/cutover and staging backup/restore acceptance.

## Closure checklist

- [x] 4.1 Role/Level catalog implementation and tests.
- [x] 4.2 Role/Level assignment and revocation implementation and tests.
- [x] 4.3 authority hierarchy and Admin capability separation.
- [x] atomic Permission Grant model and consistent Role/Direct/Policy evaluation.
- [x] F4-01 canonical scoped capability mapping and target-scope tests.
- [x] F4-02 explicit resource-family Scope Management Authority and anti-recombination tests.
- [x] canonical NPCC Permission catalog and guarded idempotent seeder.
- [x] Mongo persistence integration test for standard Permission catalog seeding and drift.
- [x] F4-03 root-of-trust architecture and implementation disposition documented.
- [x] Full CI workflow filters/conditions include PCCUsers feature branches.
- [ ] Fresh Full CI on final head, with all mandatory suites executed and no required skips.
- [ ] Fresh PCCUsers Domain CI on the same final head, with zero failed and zero skipped tests.
- [ ] Final README/PR status and evidence reconciled with the final CI SHA.

## Final status rule

When the two final CI workflows pass on the same final SHA with all mandatory suites executed, Phase 4 may be marked **implementation complete and CI accepted**.

That does not mean production bootstrap, staging operational acceptance, `ENFORCE` cutover or production readiness are complete. Those remain explicit platform release gates.

## Branch and merge state

PR #70 remains Draft and depends on PR #69. Neither PR is merged. This audit does not authorize merging either PR or enabling production enforcement.
