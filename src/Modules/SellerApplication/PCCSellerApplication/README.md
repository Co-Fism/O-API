# PCCSellerApplication

**Owner:** `SellerApplication` module  
**Status:** Policy source has been moved under this boundary; runtime policy configuration and governed management APIs are not yet implemented.

## Responsibility

PCCSellerApplication owns policy and configuration for the SellerApplication bounded context only, including:

- applicant eligibility and business-type requirements;
- required document sets and verification rules;
- document review and evidence acceptance policy;
- review assignment and approval workflow constraints;
- activation, expiry, retention and re-application constraints;
- policy versioning, effective dates and audit of policy changes.

The SellerApplication Domain remains responsible for enforcing its invariants and executing accepted decisions. PCC policy does not directly mutate User identity, credentials, account-control status, Role, Level, Permission or Scope.

## Boundary

PCCSellerApplication is a component of SellerApplication, not a shared policy service. It must not import PCCUsers internals, own User authorization, or use Central PCC as a policy engine. Policy access and management must be exposed through the SellerApplication-owned Gateway and guarded by the applicable User Gateway contracts when a policy operation requires User authority.

A policy/configuration value never creates an execution capability that the SellerApplication Domain does not implement.

## Current implementation

- The existing SellerApplication verification rules are located in `Domain/Policies/SellerApplicationVerification.policy.ts` under this PCC boundary.
- The current rules are code-backed and deterministic. Dynamic policy persistence, policy version lifecycle, authorized policy-management commands and policy-change audit are not claimed as implemented.
- SellerApplication remains dormant until both its own dedicated inbound Gateway and the official User Gateway/User Gateway Management contracts are implemented and accepted.
- No PCCUsers-to-SellerApplication bridge or temporary direct User integration is permitted.
