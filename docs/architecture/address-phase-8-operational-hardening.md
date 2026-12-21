# Address Phase 8 — Operational Hardening

## Status

This document defines the Phase 8 operational contract and evidence plan. A scenario is not considered complete merely because its test was added: the test must execute in CI and its result, logs, and recovery behavior must be reviewed.

## Scope and ownership

- Address owns its aggregate, country-policy runtime, Address API and immutable address snapshots.
- User owns canonical identity, profile completion, session revocation and access-token issuance.
- Order owns checkout and immutable shipping snapshots.
- Shared EventAudit owns transactional Outbox/committed Audit behavior.
- PCC remains a future replaceable policy source. Phase 8 must not introduce an Address-to-PCC runtime dependency.
- Historical Order snapshots and references are immutable. No production data migration, destructive collection operation, or direct database repair is part of this phase.

## Three-outcome contract

Every sensitive operation must distinguish three outcomes. A timeout or lost response is not equivalent to a failure known to have had no side effect.

| Outcome | Meaning | Required behavior |
|---|---|---|
| SUCCESS | The operation and its required durable side effects are confirmed | Return the documented result; emit one correlated completion record; never log credentials or PII |
| REJECTED / FAILED | A dependency or validation failure is known and the required operation did not complete | Fail closed; do not claim success; preserve transaction boundaries; record a classified failure without secrets; expose a safe retry/recovery instruction |
| INDETERMINATE | The caller cannot know whether a remote operation committed (timeout, disconnect, lost response, process crash) | Do not blindly replay a non-idempotent mutation; preserve an operation/correlation identifier; reconcile durable state or use an explicit idempotent recovery path |

An HTTP 5xx alone does not prove that no side effect occurred. Tests must inspect persisted state and revocation/version state independently.

## User sender-profile completion — critical sequence

The current flow in `UserService.ensureAddressSenderProfile` performs session revocation, User persistence, domain-event publication, token-version lookup and JWT signing. Phase 8 must verify each boundary independently.

Required test layers:

1. **Deterministic unit/fault-injection tests:** inject failure at session revocation, User persistence, event publication, token-version lookup and JWT signing. Assert call order, durable-write count, whether old sessions are invalidated, whether a replacement token is returned, and whether a token-created log is emitted.
2. **Real dependency integration tests:** exercise Redis token-version/session revocation and Mongo User persistence with isolated test databases/services. Include connection refusal, command timeout and restart/reconnect cases.
3. **HTTP/system tests:** drive the actual Address create endpoint and User authentication/session validation. Verify success response, explicit failure response, dropped response/timeout, retry behavior, and whether the client can recover through the supported authentication flow.

No test may treat a mocked Redis/JWT implementation as proof of real dependency behavior.

### Sender-profile invariants

- A real existing User full name is never overwritten by an address-specific sender name.
- When completion is disabled, a placeholder User profile remains unchanged and the supplied name is only an Address snapshot.
- When completion is enabled, a placeholder profile may be completed only with a validated real name.
- If session revocation cannot be confirmed, profile persistence and token issuance must not proceed.
- A replacement token is returned only after it has been signed with the current token version. A signing error or timeout must never be reported as token success.
- A persisted profile plus revoked prior sessions but no delivered replacement token is a recovery state, not a successful onboarding response. The system must provide a documented, testable recovery route (for example, fresh OTP authentication followed by an idempotent Address retry); this route must not weaken token-version checks.
- If Address persistence fails after User profile completion, the error response may carry the already-issued replacement token and a stable retry code. The token must not be written to logs, Audit payloads, metrics, or error telemetry.
- If the response is lost after the server completes the operation, retry must be safe and must not create duplicate Address aggregates or repeat non-idempotent side effects. This requires an idempotency/reconciliation contract, not an assumption that the first request failed.

## Logging and Audit policy

### Allowed operational fields

- Stable event name and outcome classification (`success`, `rejected`, `indeterminate`).
- Correlation/request ID and operation/idempotency ID, where available.
- Dependency name and operation name (for example `redis.session_revoke`, `user.persist`, `jwt.sign`, `address.event_audit.append`).
- Error class/code, retryability classification, attempt number, elapsed time and bounded retry-after guidance.
- Non-sensitive aggregate counts and version numbers only when they cannot identify a person or reveal a credential.

### Forbidden fields

Never log access/refresh/OTP tokens, JWTs, passwords, OTP codes or hashes, authorization headers, cookies, raw request/response bodies, phone numbers, names, email addresses, postal codes, street details, or full User/Address documents. Do not copy exception messages blindly: dependency errors can contain connection strings or request data.

Address EventAudit payloads remain metadata-only and PII-free. A committed Audit record is evidence of a committed business transition; an attempted operation or a failed request must not be mislabeled as committed.

### Required log assertions

- Secret canaries placed in token, phone, name, address, OTP and request-body fields do not appear in serialized logs.
- Failure logs contain the stable error classification and correlation ID but no sensitive payload.
- Logging sink failure does not convert an otherwise committed business operation into a false failure, and must be surfaced through independent health/telemetry where required.
- Repeated retries are correlated and distinguishable from duplicate business commits.

## Three test classes

- **Positive tests:** valid profile completion, address creation, EventAudit commit, checkout snapshot, token validation and owner isolation.
- **Negative tests:** invalid/unauthorized input, inactive User, missing phone/name, Redis unavailable, Mongo write failure, EventAudit append failure, stale version, duplicate idempotency key and invalid/expired/revoked token.
- **Indeterminate tests:** Redis command timeout after send, Mongo transaction commit response loss, JWT signer timeout, HTTP response loss after commit, worker/process restart between durable steps, and retry after an unknown result.

For every fault test, assert both the externally visible response and the durable state. Do not infer one from the other.

## Operational hardening gates

1. **Identity/session gate:** all User sender-profile failure points, session revocation, token version, JWT issuance, OTP recovery and HTTP response-loss cases are covered.
2. **Address/EventAudit gate:** Mongo replica-set transaction abort/commit, primary stepdown, Outbox/Audit atomicity, dispatcher replay and duplicate delivery are covered.
3. **Security/log gate:** authorization/tenant-owner isolation, token validation fail-closed behavior, log redaction, Audit PII exclusion and error-response leakage are covered.
4. **Recovery gate:** backup/restore evidence, service restart/reconnect, replay/reconciliation and operator runbooks are exercised.
5. **Load/stability gate:** bounded concurrency, soak, saturation and dependency degradation have measured thresholds and no silent loss/duplication.

A gate remains open until the test has run and its evidence has been reviewed. CI must not skip mandatory suites, reduce assertions, suppress failures or turn integration tests into mocks to obtain a green result.
