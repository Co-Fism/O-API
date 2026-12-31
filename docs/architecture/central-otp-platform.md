# Central OTP Platform — Architecture Foundation

**Status:** Initial architecture and contract scaffold; not implemented,
registered or operationally accepted.

## 1. Decision

OTP is an independent central platform capability, not an internal engine
owned by Auth. Auth is one consumer of OTP, alongside User and other modules.
The central OTP module owns its engine, Gateway and specialized PCCOTP.

This separation prevents OTP availability from being coupled to Auth
availability and gives every consumer one security and operational contract.

## 2. Bounded contexts and ownership

| Component | Owns | Must not own |
|---|---|---|
| OTP Engine | Code generation, issue, delivery orchestration, verification, consume, expiry, attempts, replay controls and receipts | User identity, login, sessions, JWTs, business workflows |
| OTP Gateway | Consumer authentication, contract validation, admission, idempotency boundary, normalized errors | OTP domain decisions or consumer workflow |
| PCCOTP | Consumer/purpose/assertion policy, assurance ceilings, TTL/attempt/rate/channel policy, operational controls | User roles, Auth login policy, consumer-domain state |
| Shared OTP Contracts | Versioned neutral types, commands, results and error codes | Runtime services, storage, providers, policy implementation |
| Auth | OTP consumption for authentication purposes; requests purpose-bound temporary proof | OTP engine, OTP storage, User/session lifecycle |
| User | Identity resolution, login orchestration, Login Challenge, credentials, sessions and JWT lifecycle | OTP mechanics or direct OTP storage |
| Notification | Delivery transport/provider capability | OTP validity, verification, purpose or assertion authority |

## 3. Request model

A consumer calls the OTP Gateway with a typed command containing:

- a stable idempotency key;
- a registered purpose;
- a delivery target and channel;
- a consumer-owned flow identifier;
- server-generated correlation context;
- optionally, a request for a registered temporary assertion kind and
  requested assurance level.

The Gateway derives the consumer identity from authenticated service credentials.
It does not trust a body field claiming which consumer is calling.

PCCOTP validates the consumer, purpose, assertion kind, allowed channel,
assurance ceiling and policy version. The consumer's requested assurance is
never itself an authorization decision. Effective TTL, attempts, resend and
rate policy are resolved centrally, not accepted as arbitrary caller overrides.

## 4. Verification receipt vs. consumer challenge

The OTP Engine returns an opaque, short-lived verification receipt bound to:

- authenticated consumer identity;
- registered purpose;
- request/flow identifier;
- verified target binding;
- effective assurance level;
- issuance and expiry times;
- a one-time/replay-protected receipt identity.

The receipt is proof that the OTP Engine verified a specific OTP transaction.
It is not a User Login Challenge, session, JWT, Role/Level assignment or
authorization grant.

For privileged login, User decides whether a secure continuation is required.
Auth may request a temporary OTP assertion for the registered authentication
purpose, but the OTP Engine only validates and issues the proof permitted by
PCCOTP. User owns the Login Challenge and decides what happens after OTP
verification. Auth must not mint an independent login challenge that can be
mistaken for User's challenge.

## 5. Failure and availability model

- Auth unavailable: OTP remains available to other authorized consumers.
- OTP Gateway/Engine unavailable: OTP consumers fail closed; no direct
  repository, Redis or provider fallback is permitted.
- PCCOTP unavailable or policy indeterminate: reject/fail closed.
- Storage unavailable: do not issue or verify successfully.
- Delivery provider rejects/fails: do not report delivery as accepted.
- Response lost after issue: retry with the same idempotency key and recover
  the original request outcome without creating an uncontrolled second code.
- Response lost after verification: receipt recovery must be idempotent and
  must not permit replay or mint a broader/second proof.
- Consumer timeout: caller may retry with the same idempotency key; it must
  never bypass OTP.
- A provider outage is not equivalent to an intentionally disabled consumer
  or module. Operational state and policy intent remain distinct.

## 6. Security requirements before runtime implementation

1. Cryptographically secure code generation with configurable length/entropy.
2. Keyed digest storage; no plaintext OTP persistence.
3. Key versioning and rotation plan independent of JWT secrets.
4. Constant-time digest comparison where applicable.
5. Atomic attempt accounting and one-time consumption.
6. Purpose, consumer, target and flow binding; anti-replay.
7. Bounded TTL, resend cooldown, attempt count and rate limits.
8. Idempotency with conflict detection and response-loss recovery.
9. Opaque receipt signing/verification, expiry and revocation semantics.
10. No secrets, OTP values, raw targets or receipt contents in logs.
11. Strict failure semantics for policy, storage and delivery dependencies.
12. Security/audit events must record metadata only, never OTP secrets or PII.
13. Explicit provider timeout, retry, circuit-breaker and recovery policy.
14. Contract versioning and consumer compatibility policy.

## 7. Module structure

```text
src/
├── Shared/
│   └── Contracts/OTP/       # neutral contracts only
└── Modules/
    └── OTP/
        ├── Domain/
        ├── Application/
        ├── Infrastructure/
        ├── Gateway/
        ├── PCCOTP/
        ├── Docs/
        └── OTP.module.ts
```

The OTP module is deliberately not imported by `src/app.module.ts` in this
stage. Its composition root is empty. This avoids activating a partially
implemented security boundary.

## 8. Parallel build and cutover plan

**Stage A — Foundation (this branch):** establish module boundary, shared
contracts, ownership documentation and a non-activation guard.

**Stage B — Domain and policy:** define transaction state machine, purpose and
assertion registry, consumer identity contract, effective policy resolution,
receipt semantics and key lifecycle.

**Stage C — Engine:** implement secure storage, cryptography, issue/verify/
consume, idempotency and recovery, with unit and fault-injection tests.

**Stage D — Gateway and PCCOTP:** implement authenticated module entry,
policy management, operational controls and integration tests.

**Stage E — Consumer migration:** migrate one purpose/consumer at a time.
Auth and User are consumers; other modules use the same Gateway contract.
The legacy engine remains unchanged until each consumer passes parity and
security acceptance.

**Stage F — Cutover and retirement:** explicitly approve routing cutover,
rollback plan, duplicate-verification prevention and only then retire legacy
OTP code. No legacy code is removed as part of the foundation.

## 9. Explicit non-goals of this foundation

- no change to Auth OTP controller/service/repository/module;
- no change to User OTP workflows or Redis logic;
- no changes to Notification provider behavior;
- no AppModule registration or active HTTP routes;
- no Redis schema/keyspace or database migration;
- no OTP policy defaults represented as production-ready;
- no JWT, login challenge, User Gateway or Auth Gateway implementation.

## 10. Acceptance boundary

This foundation is **Designed / Scaffolded** only. It is not yet
Implemented, Tested as a runtime engine, Operationally Accepted or a
replacement for the current OTP paths.
