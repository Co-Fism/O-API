# OTP Infrastructure

Planned adapters:

- secure OTP transaction storage with atomic attempt/consume semantics;
- keyed digest/HMAC management with key rotation and versioning;
- cryptographically secure code generation;
- notification delivery adapter with explicit provider acceptance/failure;
- durable idempotency and operational telemetry where required.

No storage technology, Redis keyspace, cryptographic key source or delivery
provider is selected by this scaffold. Existing Auth/User persistence and
notification wiring are not changed.
