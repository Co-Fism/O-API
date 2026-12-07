# NPCC Phase 1 — Domain Hardening Progress

**Branch:** SuperFauther/UPCC-System  
**Started from:** c5a83b6987beddbd949b0b783fdded9ec35b965f  
**Status:** In progress; not a completed Domain foundation.

## Completed in the initial implementation slice

### 1. Bounded Access Scope semantics
- A PLATFORM scope restricted to a resource family no longer matches a different resource family.
- A global PLATFORM scope (resource = *) can contain bounded scopes.
- Non-platform scopes do not widen across scope types.
- TENANT and RESOURCE scopes require an explicit resource identifier.
- Added invariant tests for cross-resource and cross-tenant containment.

### 2. Value-object immutability
- AssignmentPeriod stores timestamps internally and returns defensive Date copies.
- ActorContext stores its authentication timestamp and returns defensive Date copies.
- AuthorityCeiling defensively freezes permission and scope collections.
- AuthorityCeiling now models explicit mutation capabilities separately from rank and permission ceilings.

### 3. Explicit actor capabilities
The Domain mutation methods now distinguish these capabilities:
- changing account control status;
- assigning Roles;
- assigning Levels;
- granting Permissions;
- revoking access;
- managing Role definitions;
- managing Level definitions;
- appointing Admins;
- managing Admin Levels.

A high rank ceiling alone no longer authorizes a Role assignment. Role/Level definition mutations require their dedicated capabilities, and Level rank changes use the actor's own maximum Level rank rather than a caller-supplied ceiling.

### 4. Definition and approval lifecycle events
- Role definition rename, permission replacement and deactivation emit versioned Domain Events.
- Level rank change and deactivation emit versioned Domain Events.
- Every access-change approval/rejection is recorded, not only the final approval.
- Approval, rejection, application and explicit expiry produce status-transition events.
- Request expiry is an explicit domain operation; a failed approval attempt no longer mutates the request before throwing.

### 5. Defensive aggregate snapshots
- UserAccessProfile restore and read paths copy assignment records.
- Delegation collections are frozen.
- AccessPolicy stores copied/frozen rule structures and returns defensive rule snapshots.
- Access-change payloads are copied into immutable JSON-like snapshots and reject cyclic or non-plain objects.

### 6. Tests added
A dedicated invariant test file covers:
- Scope containment and identifier requirements;
- defensive Date and collection behavior;
- Role/Level definition event/version changes;
- approval, rejection and expiry event behavior;
- inactive definition assignment rejection;
- explicit mutation capability enforcement.

The package script test:pcc-users-domain now includes both the original and new invariant suites.

## Additional hardening completed in the current implementation slice

- Added explicit authority capabilities for Access Policy management, Delegation management, access-change approvals, and UserGroup management; these capabilities are separate from rank and permission ceilings.
- Access Policy activation/deactivation now requires an authenticated ActorContext with the dedicated policy-management capability.
- Delegation creation binds the grantor identity to the actor context and requires explicit delegation-management authority; revocation also requires the authorized grantor context.
- Access-change approve/reject/apply operations now require an ActorContext with explicit approval authority; requester and target self-approval remains forbidden.
- Added trusted permission-catalog validation port for assignment use cases; unknown, inactive, critical or non-delegable permissions are rejected by the validator.
- Added a UserGroup aggregate with controlled membership changes, explicit capability checks, self-change protection and versioned membership events. It remains separate from Tag.
- Role, Level and Permission assignments now start as SCHEDULED when their period begins in the future; an explicit-clock lifecycle reconciliation transitions them to ACTIVE or EXPIRED and emits events.
- Added security tests for policy, delegation, approval, group membership and scheduled assignment lifecycle.

## Important remaining Phase 1 work

- Split the grouped Domain source files into cohesive per-Entity, per-ValueObject, per-Event, per-Enum, per-Exception and per-Repository files without breaking barrel exports.
- Add creation events and complete version semantics for every aggregate.
- Complete lifecycle semantics for scheduled/expired assignments.
- Close remaining actor-authority gaps in policy and delegation mutation APIs.
- Add trusted permission-catalog validation to assignment use cases.
- Complete deep defensive restoration for every aggregate and test nested payload edge cases.
- Introduce deterministic time handling for all time-dependent domain operations.
- Complete UserGroup and other NPCC-required domain types.
- Add repository contract and application use-case tests.

## Verification status

- Source changes were committed to the requested working branch.
- Automated tests have been added. CI execution for the current commits is pending verification.
- TypeScript build status is pending CI verification.
- No CI success or production readiness is claimed.
- Existing User/Auth legacy fields and JWT/Role guards remain in place. No authorization cutover has been performed.
