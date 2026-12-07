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
- Access Policy activation/deactivation now requires an authenticated ActorContext, dedicated policy-management capability, and a scope covering the policy resource.
- Delegation creation binds the grantor identity to the actor context and requires explicit delegation-management authority plus containment of every delegated scope; revocation requires the authorized grantor and delegated-scope coverage.
- Access-change approve/reject/apply operations now require an ActorContext with explicit approval authority and target-user scope; requester and target self-approval remains forbidden.
- Added trusted permission-catalog validation port for assignment use cases; unknown, inactive, critical or non-delegable permissions are rejected by the validator.
- Added a UserGroup aggregate with controlled membership changes, explicit capability checks, both group-resource and target-user scope checks, self-change protection, creation/membership events and versioning. It remains separate from Tag.
- Role, Level and Permission assignments now start as SCHEDULED when their period begins in the future; explicit-clock reconciliation transitions them to ACTIVE or EXPIRED and emits events. Overlapping active/scheduled assignments are rejected, and scheduled assignments can be revoked.
- Added resource-bound authorization checks for target-user mutations, policy resources, group membership, delegated scopes and access-change approvals. Change-reason validation now occurs before aggregate mutation, and change payloads reject non-JSON values.
- Added creation events for RoleDefinition, LevelDefinition, UserAccessProfile, AccessPolicy and UserGroup aggregates; AccessChangeRequest and DelegationGrant already emitted creation events.

## Important remaining Phase 1 work

- Split the grouped Domain source files into cohesive per-Entity, per-ValueObject, per-Event, per-Enum, per-Exception and per-Repository files without breaking barrel exports.
- Add creation events and complete version semantics for every aggregate.
- Split the remaining grouped Domain source files into cohesive per-Entity, per-ValueObject, per-Event, per-Enum, per-Exception and per-Repository files without breaking barrel exports.
- Complete trusted-catalog wiring for every permission mutation path, including policy ALLOW rules and Role permission replacement; the direct user-permission grant use case is wired and fail-closed, while the Role replacement use case still needs a concrete Role repository and module registration.
- Add creation/deactivation authority and resource-scope enforcement to PermissionDefinition; aggregate versioning, events and a Mongo catalog repository are now present.
- Complete persistence/restoration adapters for RoleDefinition, LevelDefinition, DelegationGrant, AccessPolicy and AccessChangeRequest; UserAccessProfile, PermissionDefinition and UserGroup now have defensive snapshots/restoration and Mongo adapters.
- Extend deterministic Clock injection to all remaining time-dependent domain operations; Clock abstraction and application permission-grant use case exist, and AccessChangeRequest supports explicit decision timestamps, but some defaults still use system time.
- Add concrete repositories and optimistic-concurrency tests for Role, Level, Delegation, AccessPolicy and AccessChangeRequest; profile, catalog and UserGroup Mongo repositories now use version-checked writes.
- Register and test the Role permission replacement use case after its repository adapter is available.
- Add transactional outbox persistence for aggregate domain events so state changes and event records cannot diverge.
- Review and test migration compatibility for legacy User/Auth fields and guards before any authorization cutover.

## Verification status

- Source changes were committed to the requested working branch.
- Automated domain, security and application tests now cover aggregate creation authority, actor identity binding, resource scopes, permission catalog fail-closed behavior, profile restoration and lifecycle transitions. CI run 47821354659 exposed one outdated permission-catalog test fixture; the fixture was corrected in the subsequent commit and a newer run is pending verification.
- The TypeScript build for the latest commits is pending CI verification.
- No CI success or production readiness is claimed.
- Existing User/Auth legacy fields and JWT/Role guards remain in place. No authorization cutover has been performed.
