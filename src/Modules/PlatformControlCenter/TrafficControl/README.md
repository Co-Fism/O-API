# PCC Traffic Control integration boundary

This folder is reserved exclusively for the future Platform Control Center (PCC) governance integration of Shared Traffic Control. The staged dependency order is documented in [PCC Implementation Roadmap](../PCC-Implementation-Roadmap.md).

## Current status

This is an architecture boundary only. It is not a working PCC module, does not register Nest providers, and does not expose policy-management routes. PCCUsers code exists on this branch, but it is partial, incomplete, not stable and not yet a complete Gateway-integrated authorization/governance provider. This boundary must not create a second authorization model or treat the current PCCUsers slices as a completed authorization contract.

## Responsibilities when PCC is implemented

The future adapter in this folder may:

- implement the existing `TrafficControlPolicySource` contract from Shared Traffic Control;
- translate PCC-approved policy snapshots into immutable Traffic Control policies;
- require PCC authorization for viewing, proposing, approving, applying, and resetting policy changes;
- record committed policy changes through Shared EventAudit before activation;
- preserve optimistic policy-version checks and fail-closed behavior;
- scope policy governance to the correct platform/tenant/server context.

## Explicit non-goals

- No user, role, level, permission, or access-management implementation belongs here.
- No local duplicate role/permission tables or guards.
- No direct dependency from Address, User, Seller, or other business modules on this folder.
- No unaudited HTTP endpoint, environment-variable bypass, or public policy mutation.
- No PCC integration is enabled by merely creating this folder.

Implement this adapter only after the platform PCC Gateway foundation, stable User contracts and the PCCUsers Gateway integration are accepted. Until then, Shared Traffic Control continues to use its private local default policy registry; this is a transitional runtime policy source, not a substitute for PCC governance.
