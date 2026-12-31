# Central OTP Platform

**Status:** Foundation scaffold only. Not registered in `AppModule`, not serving
requests, and not a replacement for the existing Auth/User OTP implementations.

## Ownership

OTP is a platform capability independent of Auth. Auth is one consumer among
many. The OTP module owns the shared OTP lifecycle and exposes it through its
own Gateway under policy governed by its own PCCOTP.

- **OTP Engine:** issue, deliver, verify, consume, expiry, attempt controls,
  replay protection, idempotency and verification receipts.
- **OTP Gateway:** the only module-facing entry point to OTP operations.
  It authenticates the calling module/service, validates the versioned
  contract, enforces request limits and returns normalized outcomes.
- **PCCOTP:** owns consumer registration, allowed purposes, assertion kinds,
  assurance ceilings, channel permissions, TTL/attempt/rate policies,
  delivery policy and operational controls.
- **Shared OTP Contracts:** transport-neutral request/result types and stable
  error codes only. No engine, provider, Redis access, persistence or policy
  implementation belongs in Shared.

## Target structure

```text
OTP/
├── Domain/          # OTP transaction and receipt invariants
├── Application/     # issue, verify, consume and recovery use cases
├── Infrastructure/  # secure storage, cryptography and delivery adapters
├── Gateway/         # authenticated inbound module contract
├── PCCOTP/          # OTP-specific policy and consumer governance
├── Docs/
└── OTP.module.ts    # composition root; currently inactive
```

## Security invariants

1. Consumer identity is established by the Gateway, never trusted from a DTO.
2. Purpose and assertion kind must be registered and permitted by PCCOTP.
3. A requested assurance level is a request, not an authorization decision.
4. OTP requests are bound to consumer, purpose, target, flow and correlation.
5. OTP values are never stored in plaintext or emitted to logs/traces/audit.
6. Verification is one-time, expiry-bound, attempt-limited and replay-resistant.
7. Delivery failure is not success; provider/storage/policy outages fail closed.
8. Retries are idempotent; an idempotency-key conflict is explicit.
9. A verification receipt is short-lived, opaque, purpose-bound and consumer-bound.
10. An OTP receipt is not a User login challenge, session, JWT or authorization grant.

## Migration rule

The existing Auth OTP engine and User-owned OTP workflows are not modified in
this foundation branch. The central platform is built and validated in parallel.
Cutover requires explicit consumer-by-consumer migration, parity/security tests,
failure tests and an approved rollback plan. No dual-acceptance path may allow
the same purpose/flow to be verified independently by both engines.

## Current stage

Only the module boundary, initial shared contract types and architecture
documentation are present. No provider, repository, controller, scheduler,
Redis keyspace, policy persistence or runtime registration is claimed.
