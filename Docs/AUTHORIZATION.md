# Authorization
### Documentation snapshot: main — v0.32.0 development snapshot

> Package and Swagger metadata target `v0.32.0` for this active-development snapshot. This is not a Git tag or GitHub Release; O-API is not production-ready.
>
> **Ownership note (2026-12-31):** The flow descriptions below summarize current v0.32.0 behavior, not the final module ownership boundary. Auth supplies OTP mechanics only; User owns password/login continuation, sessions and JWT/token lifecycle; PCCUsers owns User account-control and access-governance decisions. See [Auth/User/PCCUsers ownership and transition contract](../src/Modules/PlatformControlCenter/Users/PCCUsers/Docs/Auth-User-PCCUsers-Ownership-and-Transition.md).
### Co-Fism

## Overview

Authentication establishes the identity of a caller. Authorization determines which resources and operations that identity may access. O-API keeps role checks, account status, and credential requirements as separate concerns.

## Roles

The current authentication/security flows recognize the following protected roles:

| Role | Summary |
|---|---|
| USER | Standard customer-facing account |
| CUSTOMER | Customer role used by credential lifecycle and role transitions |
| SELLER | Seller account; password required for login |
| ADMIN | Administrative account; password required for login |
| SUPPORT | Support account; password required for login |
| DEVELOPER | Developer-level protected account; password required for login |

Role/Level definitions and assignments are governed by PCCUsers; User may retain legacy Role/Level fields only as compatibility projections during migration. Operation-specific Permission/Scope decisions must be enforced by the applicable PCCUsers contracts and owning domain boundary. A role label alone must not be treated as permission to access every resource.

## Authentication vs Authorization

Under the current v0.32.0 login flow, protected roles require OTP verification followed by User-owned password authentication:

1. Verify an OTP sent to the account's registered email or phone.
2. Complete password authentication using a short-lived, backend-issued challenge.

The challenge is bound to the user, expires after five minutes, and can be consumed only once. OTP verification alone does not grant a JWT to protected roles.

Accounts that have a password also follow the password challenge flow. Passwordless USER/CUSTOMER accounts may complete login after OTP verification.

## Account Status

A valid credential or role does not guarantee that an account may log in. User orchestrates login eligibility checks and token issuance, while PCCUsers is the authority for account-control status and governed access decisions. Legacy User status/role fields must not become a second independently mutable authority.

Authorization decisions should also consider:
- Current account status.
- Resource ownership.
- Required role/permission for the endpoint.
- Whether the operation is valid for the resource's current state.

## Role Management and Credential Safety

Role/Level governance belongs to PCCUsers; User executes User-owned credential and identity effects required by an authorized transition. Role changes must preserve credential invariants:

- Demoting an elevated account to CUSTOMER clears its username and password credentials.
- The demoted customer can later set a new password through the OTP-protected initial-password flow.
- Administrative password removal is restricted to eligible USER/CUSTOMER accounts.
- Removing a password also removes the associated username to avoid an incomplete credential pair.
- Password changes/removal and other session-revoking operations invalidate existing sessions and outstanding login challenges.

Do not assume that a client-side role selector is authoritative. The server must validate the actor's permission and the target's eligibility for every role transition.

## Session and Challenge Revocation

User owns session revocation; revoking a user's sessions must also invalidate outstanding User-owned login challenges. This prevents a previously verified OTP challenge from being used after a security-sensitive account change.

A challenge must be treated as temporary authentication state, not as an access token.

## API Enforcement

- Use JWT authentication for protected endpoints.
- Apply role/permission guards at endpoint boundaries.
- Enforce resource ownership inside the application service, not only in the frontend.
- Re-check state before sensitive mutations.
- Return a forbidden response when the caller is authenticated but not authorized.
- Avoid exposing whether another user's private resource exists when the access policy requires concealment.

## Security Checklist

- [ ] The endpoint authenticates the caller.
- [ ] The caller's account is active and eligible.
- [ ] The required role/permission is checked server-side.
- [ ] Resource ownership or delegated access is verified.
- [ ] State transitions are validated by the service/domain layer.
- [ ] Sensitive changes revoke stale sessions/challenges where required.
- [ ] Client-supplied role, sender ID, or ownership claims are never trusted.

## Important

Possession of a valid JWT proves authentication, not universal authorization. Every endpoint must enforce its own role, permission, ownership, and business-state requirements.
