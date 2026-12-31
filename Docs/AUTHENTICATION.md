# Authentication System
### Documentation snapshot: main — v0.32.0 development snapshot

> Package and Swagger metadata target `v0.32.0` for this active-development snapshot. This is not a Git tag or GitHub Release; O-API is not production-ready.
>
> **Architecture ownership note (2026-12-31):** This document describes the existing v0.32.0 HTTP behavior, including transitional implementation details. It is not the approved target ownership model. Auth is intended to own OTP mechanics only; User owns identity, credentials/passwords, login orchestration and continuation, sessions, JWT/token lifecycle and User account workflows. User uses Auth through a purpose-bound OTP contract and decides what follows verification. See [Auth/User/PCCUsers ownership and transition contract](../src/Modules/PlatformControlCenter/Users/PCCUsers/Docs/Auth-User-PCCUsers-Ownership-and-Transition.md).
### Co-Fism

## Overview

O-API uses OTP as the first authentication factor. The next step depends on the account's credentials and role:

- Passwordless customer accounts can finish login after OTP verification.
- Accounts with a password must complete a second password step.
- Protected roles (ADMIN, SELLER, SUPPORT, and DEVELOPER) always require password authentication.

Email and phone identifiers are supported. New customer registration can be email-only; a phone number is optional.

## Authentication Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /auth/otp/request | Request an authentication OTP |
| POST | /auth/otp/verify | Verify/consume the requested OTP; current login continuation is transitional and target orchestration belongs to User |
| POST | /users/login/check-identifier | Determine whether the identifier belongs to an account and whether password is required |
| POST | /users/login/email-password | Complete login with email and password |
| POST | /users/login/phone-password | Complete login with phone and password |
| POST | /users/login/username-password | Complete login with username and password |

Confirm the live Swagger document at /api for exact DTO schemas and response examples.

## OTP Request and Verification

### 1. Request

The client submits an email address or phone number. The API:

1. Validates the request shape, declared purpose and delivery destination. (The current v0.32.0 path also performs account-flow checks; target Auth must not own User account lookup or eligibility.)
2. Generates a cryptographically secure code.
3. Creates a backend-generated UUID requestId.
4. Stores request-bound OTP state in Redis with a limited lifetime.
5. Sends the code through the appropriate notification channel.
6. Returns the requestId to the client.

Example response shape:

```json
{
  "message": "OTP sent successfully.",
  "requestId": "backend-generated-uuid"
}
```

The client must preserve this value and submit it during verification. The frontend must never generate or reuse another request's ID.

### 2. Verify

Verification submits the identifier, code, and corresponding requestId. In the current v0.32.0 implementation, the Auth service performs the HMAC-based verification and atomic consumption, then continues into User lookup/creation, PCCUsers provisioning, challenge or token behavior. The latter lifecycle actions are transitional coupling and must move behind User-owned orchestration; the target Auth contract returns only a purpose-bound OTP verification result.

OTP request state is isolated by request ID. A code issued for one request cannot be used to consume another request's state. Expired, consumed, or exhausted requests cannot be reused.

### OTP security properties

- Cryptographically secure OTP generation using Node.js crypto.
- HMAC-SHA256 OTP digest; configure a dedicated OTP_HASH_SECRET.
- Redis-backed request isolation and expiration.
- Atomic verification/consumption to prevent concurrent replay.
- Maximum of five failed attempts per OTP request.
- OTP request IDs and verification state are backend-generated and request-bound.
- Login challenge IDs belong to the User-owned login continuation lifecycle; they are not OTP objects.
- User session revocation must invalidate User-owned login challenges and relevant OTP proofs according to their purpose-bound lifecycle.

The exact expiry and cooldown values are implementation configuration; do not hardcode client-side timers as a security control.

## Role and Credential Flow

| Account state | Authentication result |
|---|---|
| New email-only customer | OTP ownership verification, customer creation, then token according to the registration flow |
| Existing passwordless USER/CUSTOMER | OTP verification can complete login |
| Any account with a password | OTP verification, then password challenge |
| ADMIN / SELLER / SUPPORT / DEVELOPER | OTP verification, then mandatory password challenge |

### Protected login sequence

1. Client requests OTP.
2. Client verifies OTP using the returned requestId.
3. If password is required, the API returns a backend-generated challengeId; it does not issue an access token yet.
4. Client submits the challenge ID and password through the appropriate password-login endpoint.
5. The backend atomically consumes the challenge, validates its user binding, checks account status and password, and issues the access token only after success.

The challenge is short-lived (five minutes) and single-use. The client must not create the challenge ID.

## Login Identifier Check

POST /users/login/check-identifier helps the frontend choose the correct flow. It reports account information and whether password authentication is required. This endpoint is informational and does not authenticate the user or issue a token.

## Password Lifecycle

### Initial password setup

Customer accounts without an existing password can set one after completing the password-setup OTP flow:

| Method | Endpoint | Purpose |
|---|---|---|
| POST | /users/me/password/otp | Request a password-setup OTP |
| PUT | /users/me/password | Set the initial password after verification |

The backend validates the proposed password before consuming the OTP, so a password that fails policy validation does not burn a valid code. Password setup revokes existing sessions/challenges and returns a replacement access token.

### Password removal

Administrative password removal is limited to eligible USER/CUSTOMER targets. The operation also removes the associated username credential so the account does not retain an incomplete username/password pair. Sessions and outstanding challenges are revoked.

When an elevated account is demoted to CUSTOMER, its username and password credentials are cleared; the customer can later use the initial-password setup flow if needed.

## Email Ownership and Change

Email changes use destination ownership verification:

1. Request verification OTP for the new email.
2. Submit the new email, verification request ID, and code to the authenticated email-change endpoint.
3. Password-bearing accounts must also submit their current password.
4. On success, the email is updated, existing sessions are revoked, and a new access token is returned.

The client must replace its stored access token with the returned token. It should not trigger a separate OTP login after a successful email change.

## Access Token

Access tokens are issued only after the account's required authentication steps are complete. JWT claims include the subject/user ID and role; token version/revocation state is also checked by the authentication infrastructure.

## Notification Delivery

- NOTIFICATION_PROVIDER=mock is intended for local development.
- NOTIFICATION_PROVIDER=smtp enables the generic Nodemailer SMTP provider.
- Gmail and other SMTP relays can be configured through SMTP_* environment variables.
- SMS currently delegates to the mock provider; a production SMS integration is still required.
- SMTP acceptance does not guarantee inbox placement. Configure SPF, DKIM, and DMARC for production email.

Never commit real SMTP credentials, JWT secrets, or OTP secrets.

## Swagger

The current Swagger grouping includes Auth - OTP and Auth - Sessions, and User authentication/credential sections. These are existing transport/documentation groupings, not the approved ownership boundary: session and token lifecycle must be User-owned. Open /api for the live OpenAPI schema.

## Responsibility Boundaries

**Auth module — target ownership**
- Purpose-bound OTP request/issue, delivery, verification and consumption.
- Secure OTP request state, expiry, attempt limits, replay protection and verification receipts.
- No User lookup/creation, PCCUsers provisioning, password/login continuation, JWT issuance or session lifecycle.

**User module — target ownership**
- Identity lookup, registration and User creation.
- Login orchestration and continuation, including password challenges.
- Password/credential lifecycle and email/phone ownership workflows (using Auth for OTP mechanics).
- User account lifecycle and integration with PCCUsers account-control/access-governance contracts.
- Session lifecycle, access-token/JWT issuance and revocation.

## Summary

- Passwordless customer: OTP → Access Token.
- Password-bearing account: OTP → Password Challenge → Access Token.
- Protected role: OTP → Mandatory Password Challenge → Access Token.
