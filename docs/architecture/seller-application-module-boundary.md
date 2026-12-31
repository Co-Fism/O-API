# SellerApplication Module Boundary and Separation Plan

**Status (2026-12-31):** Source separation is merged into `SuperFauther/UPCC-System` at `9b11df10f98f95024ef12eb3fc04868d8c287305` and CI-verified. SellerApplication remains intentionally dormant/unregistered. Its dedicated inbound Gateway and the User Gateway contracts are not yet implemented/accepted; production/operational acceptance and enabled status are not claimed.

## Implementation and verification status

The following source changes are present in the merged target branch:

- The complete former `src/Modules/User/SellerApplication` tree has been relocated to `src/Modules/SellerApplication`.
- UserModule no longer registers SellerApplication controllers, schemas, providers or lifecycle middleware.
- SellerApplication has its own `SellerApplicationModule`, and the root AppModule intentionally does not import it.
- SellerApplication verification rules have been moved under `PCCSellerApplication/Domain/Policies`, with a dedicated `PCCSellerApplicationModule`.
- SellerApplication no longer imports User or PCCUsers service/repository/schema implementations. Its application layer depends on an unbound `SellerApplicationUserGatewayPort`; the module requires an explicit Gateway provider when composed.
- PCCUsers no longer contains `ProvisionSellerAccessUseCase`, the SellerApplication-specific aggregate transition, or the `mayProvisionSellerRole` capability.
- UserService and User Entity no longer expose SellerApplication-specific credential-validation or approved-application promotion methods.
- Activation completion and stale activation recovery remain disabled until the official User Gateway exists.

**CI evidence:** Full CI on the actual merge commit [51640226420](https://github.com/Co-Fism/O-API/actions/runs/51640226420) passed, including the required SellerApplication domain/security/OTP/recovery and HTTP E2E checks. PCC Users Domain CI [51640226417](https://github.com/Co-Fism/O-API/actions/runs/51640226417) also passed on the merge commit. These runs validate the merged code tree; they do not establish production/operational acceptance.

**Still not accepted/implemented:** the dedicated inbound SellerApplication Gateway contract and runtime integration, the User Gateway and its consumer contracts, dynamic PCC policy persistence/management, production/operational acceptance, and enabling SellerApplication in the root application composition. The source relocation and policy extraction must not be reported as production-ready or enabled.

## 1. Ownership

`SellerApplication` is an independent bounded module. It owns the complete seller onboarding/application business capability:

- application draft, submission, applicant eligibility and validation;
- applicant contact verification and activation proof workflow;
- document intake, malware scanning, private storage, document review and access audit;
- reviewer assignment, operational queues, decisions, rejection and re-application rules;
- activation, expiry, retry, reconciliation and recovery state machines;
- application domain events, notification outbox, lifecycle audit and persistence.

`PCCSellerApplication` is the specialized policy/configuration component owned by SellerApplication. It governs SellerApplication policy only (eligibility criteria, required documents, verification rules, review/approval workflow, reviewer policy, activation constraints, retention and operational limits). It does not own User identity or User access authorization.

The module's own dedicated Gateway is its required future formal inbound boundary; it is not yet implemented/accepted in this dormant snapshot. External modules must not import its repositories, schemas, application services or domain internals.

## 2. Target module layout

The module is organized as one ownership unit:

```text
src/Modules/SellerApplication/
  Domain/
  Application/
    Controllers/
    Dtos/
    Ports/
    Services/
  Infrastructure/
    Audit/
    Repositories/
    Schemas/
    Security/
    Storage/
  PCCSellerApplication/
    Domain/
    Application/
    Infrastructure/
  Gateway/
    Contracts/
    Adapters/
  SellerApplication.module.ts
  README.md
```

The exact internal folders may be refined to match established O-API conventions, but ownership must remain inside this module. The PCC and Gateway are not standalone shared services and do not become part of User or PCCUsers.

## 3. User and PCCUsers boundaries

SellerApplication must not import or inject any of the following:

- `UserService`, `IUserRepository`, `UserSchema`, `UserDocument`, or User persistence collections;
- `PCCUsersService`, PCCUsers repositories, PCCUsers aggregates, or PCCUsers-specific actor capabilities;
- User-owned internal application services as a substitute for the User Gateway.

SellerApplication may hold stable User identifiers and application-owned applicant snapshots needed for its own business records. Identity authentication, profile/credential changes, account status and User access changes remain User/PCCUsers responsibilities.

A future cross-module interaction must use the official User Gateway contract. No temporary adapter, direct repository access, direct service injection, or bypass is permitted. Until that Gateway contract is implemented and approved, SellerApplication remains dormant/unregistered. It must not be added to UserModule or AppModule merely to keep old endpoints running.

## 4. PCCSellerApplication policy boundary

PCCSellerApplication owns policy decisions specific to SellerApplication. It may expose versioned policy snapshots and governed policy-management operations through the SellerApplication Gateway. It must not:

- create User identities or change credentials/profile data;
- assign User Roles, Levels, Permissions or Scopes;
- override User account-control status or PCCUsers authorization;
- grant SellerApplication capabilities that the SellerApplication domain cannot execute;
- use Central PCC or PCCUsers as a shared policy engine.

The module domain remains authoritative for validating and executing its invariants. A policy configuration alone never creates a missing execution capability.

## 5. Seller Role and Seller storefront distinction

The canonical User access catalog may retain protected/non-assignable Seller Role/Level definitions. That does not make PCCUsers the owner of SellerApplication approval or activation. PCCUsers must not receive SellerApplication IDs, approval evidence, activation workflow state or a SellerApplication-specific privileged actor capability.

After SellerApplication approval, Seller Role/Level governance remains a separate User access concern. The future User Gateway Management contract must require both the configured administrative approval and explicit applicant consent, and must let PCCUsers policy choose between (a) an authorized automatic Role transition through User Gateway or (b) recording durable eligibility for a later authorized promotion. Application approval alone must never directly mutate User Role/Level. The exact policy mode, proof of consent, idempotency, retry/recovery and audit contract remain future design/implementation gates.

The existing `EnterpriseProductSystem/Seller` module is the Seller storefront/runtime domain. It is not SellerApplication and must not be moved or conflated with seller onboarding.

## 6. Runtime and migration constraints

- SellerApplication is not registered in UserModule.
- SellerApplication is not registered in AppModule until its own Gateway and all required contracts are approved.
- No direct User/PCCUsers runtime wiring is permitted while dormant.
- Existing SellerApplication persistence, audit records, private document storage, outbox records and idempotency semantics must be preserved during relocation.
- Collection names, indexes, retention and storage paths must not be changed casually as a side effect of moving source files.
- Any schema/index/data migration requires a separately reviewed migration plan and explicit evidence.
- Existing tests must be relocated/updated and retained; tests may not be skipped, weakened or deleted to make the separation pass.

## 7. Required separation gates

1. [x] Move the complete SellerApplication implementation out of `src/Modules/User`.
2. [x] Remove all SellerApplication registrations, providers, schemas, controllers and middleware from UserModule.
3. [x] Remove SellerApplication-specific provisioning workflow and actor capabilities from PCCUsers while preserving generic User access governance.
4. [x] Replace direct User/PCCUsers dependencies with explicit, versioned Gateway ports/contracts that remain unimplemented/unwired until User Gateway is ready.
5. [x] Keep SellerApplication dormant and absent from the root application composition.
6. [x] Update affected imports, tests, architecture documents and package/test scripts in the merged separation work.
7. [x] Add boundary tests proving that UserModule does not register SellerApplication, PCCUsers has no SellerApplication provisioning path, and SellerApplication internals do not import User/PCCUsers implementation details.
8. [x] Run the full required CI matrix and dedicated relevant test suites with zero skipped tests for the merged code tree.
9. [ ] Implement and accept the User Gateway and User Gateway Management contract.
10. [ ] Implement and accept SellerApplication's own inbound Gateway and PCC policy-management surface.
11. [ ] Complete operational/production acceptance before enabling the module.

## 8. Acceptance status vocabulary

Track these separately: **Designed**, **Implemented**, **Tested**, **CI-verified**, **Operationally accepted**, and **Enabled**. A dormant module may be structurally implemented and tested while remaining intentionally not enabled.
