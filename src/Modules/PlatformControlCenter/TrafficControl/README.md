# PCCTrafficControl — Traffic Control module PCC boundary

> **Status: architecture boundary only.** This folder documents the future specialized PCC of the Shared Traffic Control capability. It is not yet an executable PCC module, does not register PCC governance providers, and does not expose governed policy-management routes.

## Module ownership model

Shared Traffic Control is the owning runtime capability. Its future module unit consists of:

- **Shared Traffic Control module:** owns traffic admission, route-protection execution, rate/capacity controls and the runtime enforcement behavior.
- **PCCTrafficControl:** owns only the supported traffic policies and configurations that Shared Traffic Control can actually execute.
- **Traffic Control Gateway:** the mandatory external entry point for other modules that need either Shared Traffic Control operations or authorized PCCTrafficControl operations.

PCCTrafficControl must be directly integrated with its own Shared Traffic Control module through explicit internal contracts. It must not access another module's private data, and it must not expose a policy for a traffic capability that the runtime does not implement.

Other modules must use Traffic Control Gateway when they need traffic-protection capabilities or authorized PCCTrafficControl operations. They must not call this PCC folder, runtime repositories, or private services directly. Route-owning modules continue to own route semantics and business authorization; PCCTrafficControl governs traffic-level exposure and protection.

## Current status

- Shared Traffic Control runtime code exists under `src/Shared/TrafficControl`.
- PCCTrafficControl is not implemented as an executable PCC module.
- A dedicated Traffic Control Gateway is not yet accepted as a complete external contract.
- The PCC policy-management adapter, authorization integration, and governed management routes are not implemented.
- PCCUsers remains partial and incomplete; it must not be treated as a completed platform-wide authorization provider.

## Responsibilities when implemented

The future PCCTrafficControl implementation may:

- govern supported route availability and route-group exposure through the Shared Traffic Control policy-source contract;
- manage rate limits, quotas, burst controls, concurrency/capacity admission and abuse/flood protection where the runtime supports them;
- require appropriate PCC authorization for viewing, proposing, approving, applying and resetting policy changes;
- record committed policy changes through Shared EventAudit before activation;
- preserve optimistic policy-version checks, bounded publication and fail-closed behavior for protected operations;
- scope policy governance to the correct platform/tenant/server context;
- expose only implemented policy-management and traffic-control operations through Traffic Control Gateway.

## Explicit non-goals

- No user, role, level, permission, or access-management implementation belongs here.
- No local duplicate role/permission tables or guards.
- No direct dependency from Address, User, Seller, or other business modules on this PCC folder or Shared Traffic Control internals; consumers use Traffic Control Gateway when they need its capabilities.
- No unaudited HTTP endpoint, environment-variable bypass, or public policy mutation.
- No claim that a PCC or Gateway is implemented merely because a README, folder, interface or policy-source seam exists.

The implementation order must follow the module-owned model: stabilize the Shared Traffic Control runtime and its supported contracts, build its own Gateway and PCCTrafficControl together, and accept their integration only after authorization, audit, failure and operational evidence exists. No PCCUsers Gateway or platform-wide PCC Gateway is a prerequisite.