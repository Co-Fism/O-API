# Authorization
### Documentation snapshot: main — development package v0.26.18 (unreleased)

> O-API is under active development and is not approved for production use. This package version is unreleased; no Git tag or GitHub Release is implied.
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

Role names and operation-specific permissions are enforced by the relevant guards and services. A role label alone must not be treated as permission to access every resource.

## Authentication vs Authorization

All protected roles require two authentication steps:

1. Verify an OTP sent to the account's registered email or phone.
2. Complete password authentication using a short-lived, backend-issued challenge.

The challenge is bound to the user, expires after five minutes, and can be consumed only once. OTP verification alone does not grant a JWT to protected roles.

Accounts that have a password also follow the password challenge flow. Passwordless USER/CUSTOMER accounts may complete login after OTP verification.

## Account Status

A valid credential or role does not guarantee that an account may log in. Authentication checks the account's current login eligibility before issuing a token.

Authorization decisions should also consider:
- Current account status.
- Resource ownership.
- Required role/permission for the endpoint.
- Whether the operation is valid for the resource's current state.

## Role Management and Credential Safety

Role changes must preserve credential invariants:

- Demoting an elevated account to CUSTOMER clears its username and password credentials.
- The demoted customer can later set a new password through the OTP-protected initial-password flow.
- Administrative password removal is restricted to eligible USER/CUSTOMER accounts.
- Removing a password also removes the associated username to avoid an incomplete credential pair.
- Password changes/removal and other session-revoking operations invalidate existing sessions and outstanding login challenges.

Do not assume that a client-side role selector is authoritative. The server must validate the actor's permission and the target's eligibility for every role transition.

## Session and Challenge Revocation

Revoking a user's sessions must also invalidate outstanding login challenges. This prevents a previously verified OTP challenge from being used after a security-sensitive account change.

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
