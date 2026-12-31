# Auth, User and PCCUsers — Ownership and Transition Contract

**Status:** approved architectural direction; current implementation is transitional and does not yet conform.  
**Baseline reviewed:** `SuperFauther/UPCC-System` at `9b11df10f98f95024ef12eb3fc04868d8c287305` (2026-12-31).  
**Scope:** ownership, dependency direction and migration boundaries for Auth, User and PCCUsers. This document does not claim the target architecture is implemented.

## 1. Governing rule

The three bounded contexts cooperate but must not collapse into one another:

- **Auth owns OTP mechanics**: issuing, delivering, verifying and consuming one-time codes, with purpose/request binding, expiry, attempt controls and replay protection.
- **User owns identity and the user authentication lifecycle**: identity/profile, credentials/passwords, login orchestration and continuation, login challenges, sessions, JWT/token issuance and revocation, and account lifecycle workflows.
- **PCCUsers owns User access governance**: account-control decisions/status, Role and Level catalog and assignments, Permission and Scope grants, delegation, access policies, approval/change workflows and authorization evaluation.

Authentication proves control of an authentication factor or establishes a verified fact. It does not decide what User lifecycle transition follows. Authorization and account-control decisions remain with PCCUsers. User orchestrates its own lifecycle using those results.

## 2. Auth — target ownership

Auth is a reusable OTP capability, not the owner of User identity or the login/session lifecycle.

Auth may:
- create a purpose-bound OTP request and securely deliver its code;
- verify and consume a code for the exact request, identifier and declared purpose;
- enforce expiry, attempt limits, single-use semantics, replay resistance and delivery failure cleanup;
- return a non-forgeable, short-lived verification result/proof bound to the verified request and purpose;
- expose the same OTP engine to User workflows such as login verification, password setup and email/phone ownership verification.

Auth must not:
- look up, create, persist or mutate User identities;
- provision or query PCCUsers profiles, roles or account-control state;
- decide whether a User is registered, active, eligible for login or requires a password;
- own password validation, login continuation, privileged-login challenges or session lifecycle;
- issue/revoke JWTs or manage User sessions;
- import User repositories/entities or PCCUsers application services.

The precise proof/receipt representation, signing/binding and internal transport are implementation design work. It must be purpose-bound, single-use where required, integrity-protected and non-replayable; callers must not be able to convert a proof for one purpose into another.

## 3. User — target ownership

User is the source of truth for:
- User identity and profile data;
- credentials and password lifecycle;
- login identifier resolution and login orchestration;
- deciding the next step after successful OTP verification;
- privileged-login continuation/challenge lifecycle;
- session lifecycle, JWT issuance and token revocation;
- registration, account lifecycle and identity-owned workflows.

User invokes Auth through a narrow OTP contract. Auth returns only the result of the OTP operation; User decides whether to create an identity, continue login, permit password setup, confirm ownership or perform another User-owned transition.

User integrates internally with PCCUsers through explicit, narrow application contracts for account-control and access-governance decisions. This is a legitimate internal dependency, not a reason to route User's own internal calls through User Gateway. User must not duplicate PCCUsers as an independent source of account-control or authorization truth.

## 4. PCCUsers — target ownership

PCCUsers owns:
- User account-control status and its policy-governed transitions;
- User Role and Level definitions/assignments;
- Permission definitions/assignments and exact Scope-bound grants;
- User access policies and deterministic authorization decisions;
- delegation, UserGroup and AccessChangeRequest governance as those capabilities are completed.

PCCUsers does not own:
- identity/profile fields, email/phone/password credentials or login;
- OTP generation, delivery or verification;
- JWT/session issuance or revocation;
- SellerApplication eligibility, submission, review, approval or lifecycle;
- commerce, Address or other modules' domain policies.

Any User-owned compatibility fields for Role, Level or status must be explicitly treated as transitional projections, not competing sources of truth. The migration must preserve compatibility until every consumer and write path is accounted for; no partial cutover may silently create two authorities.

## 5. Current implementation at the reviewed baseline

The following is observed code, not the target design:

| Concern | Current code evidence | Assessment |
|---|---|---|
| Auth module dependencies | `AuthModule` imports `UserModule` and `AuthSharedModule`. | Auth is coupled to User and shared security composition. |
| Auth service | `AuthService` injects `IUserRepository`, `PCCUsersService`, `JwtService`, token revocation and security logging in addition to OTP repository and notification delivery; it also imports User-owned Email/Phone value objects and User entity/role/status types. | Auth exceeds OTP ownership and directly depends on User/PCCUsers implementation details. |
| OTP verification | Auth verifies/consumes OTP, looks up or creates User, provisions PCCUsers and may issue JWT or create a login challenge. | User lifecycle and access governance decisions are embedded in Auth. |
| Logout/session | Auth exposes logout and logout-all and revokes tokens. | Session/token lifecycle is split across Auth and User. |
| User service | User handles password login/credentials, JWT/session behavior, PCC checks and account workflows. | User is already the main owner for these concerns, but responsibilities overlap with Auth. |
| User purpose OTP | User contains separate Redis/HMAC-based OTP issuance/consumption for password setup and email ownership. | OTP mechanics are duplicated instead of using the shared Auth OTP capability. |
| Shared Auth module | `AuthSharedModule` imports and exports `PCCUsersModule`. | Shared security infrastructure has an inappropriate direct PCCUsers dependency. |
| PCCUsers | User and Auth directly consume PCCUsers services/use cases. | Internal coupling exists; it needs explicit contracts and controlled exports, not an external Gateway loop. |
| User Gateway | No accepted User Gateway contract/implementation is established. | External module-to-User access must not be described as Gateway-integrated. |

These observations do not by themselves authorize immediate code moves. The dependency and behavior inventory must be completed before refactoring so existing registration, OTP, recovery, login, logout, provisioning and failure semantics are preserved.

## 6. Required dependency direction

Target dependency shape:

```text
External modules / clients
          |
          v
      User Gateway  (future; User-owned external boundary)
          |
          v
      User application / lifecycle
          |                  |
          | OTP contract     | access-governance contract
          v                  v
         Auth             PCCUsers
      (OTP engine)      (User access policy)
```

The diagram is conceptual, not a claim that these components or contracts currently exist.

Rules:
1. Auth must not depend on User or PCCUsers.
2. User may depend on Auth through an OTP port/contract.
3. User may depend internally on PCCUsers through narrow, explicit contracts.
4. PCCUsers may consume User identity references/contracts where required, but must not own User identity or credentials.
5. External consumers use User Gateway for User capabilities and authorized PCCUsers capabilities once it is implemented.
6. User's internal calls to Auth and PCCUsers do not traverse User Gateway.
7. Shared infrastructure must not import a domain module merely to make its providers globally available. JWT/security primitives should be separated from OTP and PCCUsers-specific composition.

## 7. Migration sequence and safeguards

1. **Contract inventory:** enumerate every OTP purpose, request/verify path, login continuation, password/email ownership workflow, User creation/provisioning path, session/JWT operation and PCCUsers call.
2. **OTP contract design:** define purpose-bound request/verify/consume operations and the verification proof/receipt contract. Preserve delivery, TTL, attempt, replay and cleanup guarantees.
3. **User orchestration extraction:** move User lookup/creation, PCC provisioning, login continuation and session/token decisions behind User-owned application services. Auth must return an OTP result, not a User or token.
4. **Shared OTP adoption:** migrate User password-setup and email/phone ownership OTP workflows to Auth's engine without transferring ownership of those workflows to Auth.
5. **Session/token consolidation:** make User the single lifecycle owner while retaining shared low-level JWT/crypto/Redis primitives where appropriate.
6. **PCCUsers contract tightening:** define narrow internal application ports; remove broad module exports only after all consumers are migrated and tests prove no behavior loss.
7. **Shared module decomposition:** remove PCCUsers from generic AuthShared infrastructure; split generic token/security primitives from module-specific composition.
8. **User Gateway:** after User contracts and lifecycle stabilize, implement the User-owned external Gateway for User and authorized PCCUsers operations.
9. **Cutover and acceptance:** migrate legacy fields/guards/consumers with explicit compatibility projections, reconciliation and rollback; only claim acceptance after integration, security, concurrency, failure-injection and operational evidence.

No step may weaken or skip existing tests. Required regression coverage includes OTP purpose confusion, replay, expiry, delivery failure, duplicate requests, User creation idempotency, PCC provisioning recovery, password continuation, privileged login, JWT/session revocation, dependency outages and compatibility projections.

## 8. Status and open design decisions

**Current status:** code-present transitional implementation; target boundary is documented but not implemented/integrated.

Before implementation, the following must be resolved in the detailed contract:
- exact OTP purpose registry and which component is allowed to request each purpose;
- verification proof/receipt format, integrity protection, expiry and one-time consumption semantics;
- transactional/recovery behavior when OTP is consumed but User transition or PCC provisioning fails;
- how Auth delivery templates and channel selection are configured without owning User workflow;
- which shared JWT/Redis/security providers remain generic and where their module composition belongs;
- precise PCCUsers internal contract surface and legacy Role/Level/status projection retirement gates.

**Acceptance rule:** Auth is accepted as OTP-only only when it has no User/PCCUsers lifecycle dependency; User is accepted as lifecycle owner only when all login/session/token workflows are consistently owned there; PCCUsers remains the sole authority for access governance. Passing CI alone does not establish these architecture or operational gates.
