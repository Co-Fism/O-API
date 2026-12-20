# PCC Traffic Control integration boundary

This folder is reserved exclusively for the future Platform Control Center (PCC) governance integration of Shared Traffic Control.

## Current status

This is an architecture boundary only. It is not a working PCC module, does not register Nest providers, and does not expose policy-management routes. The current branch does not contain the PCC user-role/access-level management implementation, so this boundary must not create a second authorization model or pretend that PCC authorization exists.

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

When PCC is aligned with `main`, implement this adapter against the actual PCC authorization and governance capabilities available there. Until then, Shared Traffic Control continues to use its private local default policy registry.
