# PCCUsers — User Control Plane Foundation

## Purpose

PCCUsers is the PCC-owned control plane for user governance. PCC is a management surface for authorized Owners, Administrators, and Developers; its policies may affect every platform user, while ordinary customers and sellers do not become direct PCC operators.

The User module remains the identity and credential authority. PCCUsers is intended to become the authority for account control status, role and level definitions/assignments, permissions, scopes, and user access policies after a coordinated migration.

## First implementation boundary

This foundation introduces:

- A separate `pcc_user_registry` collection keyed by the immutable User `userId`.
- An explicit control tier: `N`, `B`, or `E`.
- Schema and aggregate revision markers to support future evolution and controlled rollback.
- An append-only, versioned `pcc_user_events` journal.
- An idempotent registration service that can safely be retried after partial failure.
- A standalone Nest module registered by the application composition root.

It intentionally does **not** copy legacy User role, level, or account-status values yet. The existing User model remains the source of truth for those fields until the authorization migration is implemented end-to-end. This avoids dual sources of truth and prevents an incomplete cutover from weakening existing guards.

## Tier evolution and rollback

N/B/E is modeled as a control-plane capability tier, not as three separate implementations or databases. Future capabilities must be registered as versioned capabilities/policies with explicit prerequisites and migrations.

A tier change must not delete data that belongs to a higher tier. Downgrading should deactivate or quarantine unsupported capability assignments while retaining their versioned history, so a later upgrade can restore or migrate them. Destructive removal requires an explicit migration/retention operation and audit trail; it must not happen as a side effect of changing N/B/E.

Mandatory security invariants are outside the tier capability matrix. No tier transition may disable server-side authorization, default-deny/fail-closed behavior, tenant/resource isolation, privileged-action audit, or protection against self-escalation.

## Event and audit boundary

The PCCUsers event journal records domain evolution for the PCCUsers aggregate. It is not a replacement for Shared/EventAudit, which remains the platform-wide audit, reliability, and compliance infrastructure. Sensitive credentials, passwords, OTP values, bearer tokens, and secret material must never be placed in PCCUsers event payloads.

The initial registration event is deterministic and idempotent per User identity. The registry is a rebuildable control-plane projection; the event journal is retained as the evolution history.

## Next migration steps

1. Inventory all User role/level/status reads and writes, JWT claims, guards, and cross-module consumers.
2. Define the PCCUsers authorization contract and a compatibility adapter for existing role checks.
3. Integrate every User creation/recovery path with idempotent PCCUsers registration.
4. Migrate account control status, role, and level ownership without changing identity/credential ownership.
5. Switch authorization consumers gradually, with regression tests and token/session revocation where required.
6. Remove legacy fields only after all consumers and persisted records have completed the verified cutover.

## Implementation status

Implemented in this branch: registry/event schemas, tier enum, registration service, Nest module, and application module registration.

Not yet implemented: automatic registration from all User creation paths, role/level/status migration, authorization engine, policy editing, approvals, and N/B/E capability enforcement. This foundation is not by itself production-ready authorization.
