# NPCC Phase 4 — Closure Audit

**Audit date:** 2026-12-24  
**Audited branch:** `feature/pcc-users-phase-4-completion`  
**Code reviewed through:** `0a862f280882c0d271f229ec904e0cecc68ddc99`  
**Related PR:** [#70 — PCCUsers Phase 4.4](https://github.com/Co-Fism/O-API/pull/70)  
**Dependency:** [#69 — SellerApplication separation](https://github.com/Co-Fism/O-API/pull/69)

## Executive decision

**Phase 4 is not ready to be formally closed yet.**

The Role/Level catalog, assignment lifecycle and authority hierarchy (4.1–4.3) have implementation and automated test evidence. The Phase 4.4 scoped Permission Grant model and effective-profile changes are also implemented, and the previous dedicated PCCUsers CI run passed. However, the current integration boundary does not yet construct the complete authorized ActorContext required by all Phase 4 commands, and the Full CI run previously reported as successful skipped mandatory matrix steps.

This audit distinguishes code implementation from runtime integration and operational acceptance. A green workflow summary alone is not Phase 4 acceptance.

## Phase-by-phase assessment

| Area | Implementation assessment | Test evidence | Closure status |
|---|---|---|---|
| 4.1 — NPCC Role/Level catalog | Canonical immutable Role/Level catalog, IDs, ownership, rank and assignability invariants are implemented. Seeding is explicit and idempotent. | Domain and Mongo catalog tests are included in the dedicated suite. | **Technically complete** |
| 4.2 — Assignment lifecycle | Role/Level assign and revoke commands enforce ActorContext, target scope, idempotency, expected version, rank ceilings, ownership and transactional profile/outbox/receipt updates. | Domain, application and Mongo integration tests are included in the dedicated suite. | **Technically complete** |
| 4.3 — Authority hierarchy | Strict higher-than-target checks cover active and scheduled Role/Level assignments; Admin appointment and Admin Level management remain separate capabilities. | Domain and application regression tests are included in the dedicated suite. | **Technically complete** |
| 4.4 — Permission/Scope and integration hardening | Atomic scoped Permission Grants, catalog validation, Role/Direct/Policy evaluation semantics, fail-closed legacy handling and effective-profile integration are implemented. | Scoped-grant, cross-scope, expiry, policy, effective-profile and persistence tests are present. | **Implemented, integration acceptance open** |

## Confirmed positive evidence

1. The dedicated PCCUsers Domain CI run **51440062317** passed on commit `6357ab220c53d474dbb67918c59c123cdcaff985`: **196 passed, 0 failed, 0 skipped**. It also completed the isolated persistence-index audit and full application build.
2. The Full CI run **51440062346** completed with overall conclusion `success` on the same commit.
3. The scoped Permission Grant contract binds permission code, exact Scope, effect, source and validity. Role and direct grants use the same matching semantics; a code-only legacy Role permission does not authorize.
4. Detached legacy AccessPolicy Permission/Scope arrays remain readable for audit but do not become executable grants. No guessed Cartesian expansion or guessed Role Scope migration is allowed.
5. The effective access profile now exposes scoped Permission Grants without a parallel detached `scopes` collection. Consumers must read each Scope from its corresponding Permission Grant.
6. Existing JWT/HTTP, optional JWT and WebSocket tests cover Redis/PCC resolver outages and non-active account denial. The dedicated test script includes these suites.

## Findings that still block Phase 4 closure

### F4-01 — Actor capability construction is incomplete

`PCCActorContextFactory.create()` currently derives `mayChangeAccountStatus` from the `pcc.users.account-status.change` grant, but does not derive the other `AuthorityCapabilities` from trusted PCC state. Those capabilities therefore remain false on factory-created contexts, including role/level assignment, permission grant/revocation, definition management, Admin appointment and Admin Level management.

This means the domain commands can pass tests with manually constructed ActorContexts, while the production authority factory does not yet provide the complete governed authority needed to execute those commands.

**Required before closure:** define a canonical, versioned mapping between trusted Permission Catalog definitions and each supported capability; validate the mapped Permission/Scope pair and active account state; add positive, negative, wrong-scope, inactive-catalog and expiry tests for every Phase 4 capability. Do not infer authority from a Role name, Level name, JWT claim or caller-supplied flag.

### F4-02 — Scope-management authority needs an explicit source contract

`AuthorityCeiling` stores Permission Grants and scope-management scopes as separate fields, but its current creation/factory path also derives management scopes from Permission Grant scopes. This leaves the intended distinction between “may execute this Permission in this Scope” and “may manage this Scope” insufficiently explicit.

**Required before closure:** define the trusted source and semantics for scope-management authority, then ensure permission/scope pairs cannot be detached or recombined. Preserve the approved atomic Permission Grant model; do not solve this by flattening or cross-producting Permission and Scope lists. Add regression tests proving that a grant for one operation cannot supply unrelated management authority.

### F4-03 — Trusted first-administrator/bootstrap path is not accepted

The NPCC seeder seeds the standard Role/Level definitions and requires an already trusted `ActorContext`. The audited PCCUsers module does not establish an accepted first-Owner/root-of-trust path or an initial governed Permission Catalog bootstrap path.

**Required before production acceptance:** document and implement the separately reviewed bootstrap boundary, including first Owner authority, Permission Catalog initialization, one-time/replay protection, audit evidence and recovery. No Owner may be synthesized from environment variables, a caller ID, a JWT Role claim or an ordinary registration flow.

This is a security/bootstrap prerequisite and must not be hidden inside ordinary Role assignment.

### F4-04 — Full CI matrix was not fully exercised

Full CI run **51440062346** had overall conclusion `success`, but four relevant steps were skipped:
- mandatory Enterprise Product/Seller Application suite verification;
- Enterprise Product domain suite;
- Seller Application domain/security/OTP/recovery suite;
- Seller Application live HTTP E2E suite.

The cause was that the CI branch conditions did not include `feature/pcc-users-*`.

**Correction prepared on this branch:** the Full CI workflow now includes PCCUsers branches in its pull-request filters and required-suite conditions; the dedicated PCCUsers workflow now also runs for PRs targeting `main` or `feature/pcc-users-*`.

**Required before closure:** obtain fresh Full CI and PCCUsers Domain CI results on the final Phase 4 head. The mandatory suites must run; a skipped required suite is not accepted as a passing gate.

## Deliberately outside Phase 4

These items must not be pulled into Phase 4 merely to make the phase look larger:

- User Gateway implementation and external PCCUsers operations through that Gateway. Per the agreed sequence, this follows PCCUsers stabilization and is owned by the User module.
- PCCUser Gateway Management. This follows User Gateway implementation.
- Complete reusable Permission decision engine, advanced Scope hierarchy/composition, policy precedence/conflict framework, full Delegation lifecycle and UserGroup lifecycle. These belong to Phase 5.
- SellerApplication business eligibility, review and approval workflow. SellerApplication remains a separate module; PCCUsers only governs any later User access change through the official User Gateway.
- Production migration/cutover and staging operational acceptance. These require their own explicit data and infrastructure evidence; no guessed legacy Scope migration is permitted.

## Closure checklist

- [x] 4.1 Role/Level catalog implementation and automated tests.
- [x] 4.2 Role/Level assignment and revocation implementation and automated tests.
- [x] 4.3 strict authority hierarchy and Admin capability separation.
- [x] Scoped Permission Grant model, Role/Direct/Policy binding and fail-closed legacy behavior implemented.
- [x] Effective-profile output no longer exposes detached Scope projections.
- [x] Dedicated PCCUsers suite has a recorded 196/0/0 successful run on the previous reviewed commit.
- [x] CI workflow filters/conditions corrected on the working branch.
- [ ] F4-01: complete trusted capability mapping and tests.
- [ ] F4-02: explicit scope-management authority source and anti-recombination tests.
- [ ] F4-03: trusted bootstrap/root-of-trust design and implementation disposition approved.
- [ ] Fresh Full CI on final head, with all mandatory suites executed and no required skips.
- [ ] Fresh PCCUsers Domain CI on the same final head, with zero failed and zero skipped tests.
- [ ] README and PR description reconciled with the final evidence and remaining out-of-scope work.

## Branch and merge state

PR #70 remains Draft and depends on PR #69. Neither PR is merged. This audit does not authorize merging either PR or enabling production enforcement.
