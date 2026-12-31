# OTP Domain

Owns the invariants for OTP transactions, verification attempts, one-time
consumption, target/context binding and verification receipts.

The domain must not depend on NestJS, Redis, Notification, Auth, User or PCCOTP
infrastructure. Purpose/consumer authorization is supplied as an explicit
policy decision; the domain must not infer authority from request data.

Domain entities and state transitions will be introduced after the
transaction lifecycle and receipt semantics are approved.
