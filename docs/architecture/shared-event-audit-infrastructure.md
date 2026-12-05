# Shared Event & Audit Infrastructure

Status: **Foundation in progress — not production-ready as a complete subsystem**

## 1. Purpose and ownership

This is a transport-neutral shared capability under `src/Shared/EventAudit`. It owns event contracts, schema evolution, delivery coordination, consumer idempotency, operation attempts, audit evidence and operational visibility.

It does **not** own business decisions or domain state. Seller Application is the first migration consumer; Product and other modules must adopt the same contracts without importing Seller Application code.

The existing Seller Application embedded outbox and `MongoDomainEventInboxService` are compatibility surfaces during migration. Do not remove, replace or dual-publish them until parity, migration and rollback have been demonstrated.

## 2. Non-negotiable delivery and consistency rules

1. **At-least-once delivery only.** Never promise exactly-once transport. A stable `eventId` identifies one logical event across retries and replay.
2. **Attempt identity is separate.** Every automatic dispatch, manual replay or recovery gets a new `attemptId`; it never changes `eventId` or the original `operationId`.
3. **Atomic state plus outbox.** A domain mutation and its outbox append must commit in the same MongoDB transaction, or in the same atomic aggregate-document CAS when the aggregate and outbox share a document. Never publish before durable commit.
4. **Transactional inbox.** A consumer inserts its unique `(consumerName, eventId)` receipt and applies MongoDB-local effects in one transaction/session. External effects are represented by another outbox and use provider-level idempotency keys.
5. **Fenced leases.** Every claim uses a fresh unguessable fencing token. Only the current token may acknowledge, retry or release a lease. A stale worker must not overwrite a newer owner's result.
6. **Bounded retries.** Retry scheduling is durable, capped and observable. Terminal failure is not silently requeued. Manual replay is an explicit, authorized, audited one-shot action.
7. **Version safety.** Validate the envelope and payload against a registered `eventName + schemaVersion`. Never publish an unsupported explicit version. Legacy records require an explicit compatibility rule, not an implicit fallback.
8. **Tenant isolation.** If a tenant is present, it is part of every read, unique key, claim, audit query and authorization decision. Never infer tenant identity from untrusted payload fields.
9. **Data minimization.** Event payloads are allowlisted domain facts, not serialized aggregates, DTOs, documents or request bodies. No credentials, OTPs, contact details, national IDs, storage keys, file contents or raw provider errors.
10. **Audit evidence is typed.** `PRE_COMMIT_INTENT` is not proof of commit. `COMMITTED` is written at the durable mutation boundary. `HTTP_OUTCOME` describes the request result. `DELIVERY_ATTEMPT` describes transport/consumer execution.
11. **No hidden success.** A publish attempt is not `PUBLISHED` until the configured transport confirms acceptance. A consumer receipt is not `PROCESSED` until its transaction commits.
12. **Retention is fenced.** Do not delete an aggregate/tombstone while required outbox delivery or private cleanup remains pending, failed, unknown or leased.

## 3. Canonical identities

- `eventId`: immutable identity of one logical event.
- `operationId`: identity of the business operation that caused the event; may produce multiple events.
- `attemptId`: identity of one execution/delivery/replay attempt.
- `correlationId`: request/workflow trace identity.
- `causationId`: event or command that directly caused this event.
- `tenantId`: trusted tenant boundary when multi-tenancy is enabled.
- `module`, `eventName`, `schemaVersion`: routing and compatibility contract.
- `occurredAt`: domain occurrence time, not publish or receive time.

The shared kernel now includes validated event contracts, a version-aware schema registry, transactional MongoDB Outbox persistence, durable delivery-attempt records, and a transport-neutral bounded dispatcher. Existing Seller Application producers and consumers are still not wired to this shared path.

## 4. Target components

### A. Shared Event Kernel
- Immutable envelope and normalized identifiers.
- Runtime validation and schema registry.
- Version compatibility policy and explicit upcasters.
- Domain event naming and payload allowlist conventions.
- Request/command context propagation.
- No dependency on MongoDB, Redis, HTTP or a message broker.

### B. Transactional Outbox and Dispatcher
- Storage port and MongoDB implementation.
- Atomic append alongside aggregate mutation.
- Atomic claim with fencing token and lease expiry.
- Bounded batch size and worker concurrency.
- At-least-once publisher adapter.
- Retry policy with capped exponential backoff and jitter.
- Terminal FAILED state and poison-event isolation.
- Graceful shutdown and crash recovery.

### C. Transactional Inbox
- Unique consumer/event receipt.
- Atomic receipt plus local MongoDB effects.
- Identity conflict detection if the same eventId arrives with different immutable metadata.
- Explicit processing state and recovery rules.
- No remote network calls inside the transaction callback.

### D. Audit Engine
- Append-only record port and durable implementation.
- Typed evidence classification and normalized error codes.
- Canonical serialization and HMAC/signature versioning.
- Key rotation and verification against historical key versions.
- Strict redaction/allowlisting before persistence.
- Separate authorization for write, read, verify and export.
- Tamper-evidence verification and integrity alerts.

### E. Background Operations
- Durable operation and attempt records.
- Lease ownership and fencing.
- Retry/recovery/manual replay policy.
- Actor, reason and approval evidence for operator actions.
- Bounded attempt history and retention.

### F. Observability and Operations
- Queue depth, oldest pending age, publish latency and retry rates.
- Counts for PENDING, PROCESSING, PUBLISHED and FAILED.
- Stale lease and poison-event alerts.
- Correlation search without exposing payloads.
- P50/P95/P99 metrics and bounded-cardinality labels.
- Readiness/liveness separated from dependency diagnostics.

## 5. Delivery semantics and state machines

Outbox state machine:

`PENDING -> PROCESSING -> PUBLISHED`

`PROCESSING -> PENDING` for a retryable failure after the lease is released by its current owner.

`PROCESSING -> FAILED` when the durable retry policy is exhausted or the event is permanently invalid.

A stale PROCESSING lease can be reclaimed only after its lease deadline; the new owner gets a new fencing token. The old owner must be unable to acknowledge.

Inbox state machine:

`RECEIVED -> PROCESSED` in one database transaction. A duplicate key is acknowledged as duplicate only after verifying immutable event identity. Failed transactions leave no committed receipt or local side effect.

Attempt state machine:

`STARTED -> SUCCEEDED | FAILED | ABANDONED`

An attempt is never mutated into another attempt. Recovery appends a new attempt/outcome record or performs an explicitly modelled terminal transition under a fenced claim.

## 6. Phased roadmap and acceptance gates

### Phase 0 — Inventory and contracts (current)
- [x] Inspect current shared inbox, request context, Seller Application outbox and audit.
- [x] Add transport-neutral versioned envelope contract.
- [x] Separate event, operation and attempt identities.
- [x] Add runtime payload schema registry.
- [x] Add typed audit evidence contract.
- [x] Restrict event and audit payload values to bounded JSON data; reject sensitive audit detail keys and deeply freeze parsed payloads.
- [x] Add ADR for transaction boundary, storage port and event retention policy.
- [x] Add MongoDB transactional outbox persistence port and adapter with atomic claims, lease fencing, retry/failure transitions and guarded retention purge.
- [x] Bind a versioned retention policy to each event schema registration; snapshot the resolved policy at append time.
- **Gate:** contract tests and TypeScript build pass; no existing consumer behavior changes.

### Phase 1 — Persistence ports and MongoDB outbox
- [x] Define a persistence port independently of business aggregates.
- [x] Implement MongoDB durable append requiring the caller's active transaction/session.
- [x] Add unique event identity, due-claim, tenant lookup and guarded retention indexes.
- [x] Implement atomic claim, monotonically increasing lease generation, unguessable lease token, ack, retry and terminal failure transitions.
- [x] Add explicit retention policy registration, immutable policy snapshots and guarded purge; no TTL index is used.
- [ ] Add production migration/rollout command and crash-after-publish-before-ack dispatcher tests in Phase 2.
- **Gate:** transaction rollback removes both business mutation and outbox row; competing workers cannot claim the same live lease; stale workers cannot acknowledge; permanent/held/undelivered records cannot be purged.

### Phase 2 — Dispatcher and retry engine
- [x] Add a transport-neutral publisher port; publisher success means durable transport acceptance, not consumer completion.
- [x] Add bounded batch polling, concurrency and batch-size limits, publish timeout and graceful stop.
- [x] Add capped exponential full-jitter backoff and normalized retryable/non-retryable error classification.
- [x] Persist a unique attempt record atomically with each claim; atomically complete the attempt with Outbox acknowledgement/retry/failure.
- [x] Use MongoDB server time for production lease eligibility and lease fencing; allow an explicit clock only in tests.
- [x] Enforce the retry budget in persistence, including a crashed final attempt whose lease expires.
- [x] Keep the same eventId across redelivery and assign a new attemptId for every claim/recovery.
- [x] Cascade delivery-attempt cleanup in the same transaction as eligible TTL Outbox deletion.
- [ ] Add an end-to-end transport integration test for broker acceptance followed by process death before acknowledgement.
- [ ] Add fault-injection tests for MongoDB outage/reconnection, process restart and permanently invalid/poison events.
- [ ] Add worker health/metrics and deployment wiring; the dispatcher is currently an explicit service, not automatically started by Nest.
- **Gate:** no unbounded memory growth, retry storm or hidden event loss; transport acceptance crash window is proven with the real publisher adapter.

### Phase 3 — Shared Inbox and legacy compatibility bridge
- [x] Add a shared Inbox persistence port and MongoDB adapter with unique `(consumerName,eventId)` receipts.
- [x] Store only a SHA-256 fingerprint of the canonical immutable event envelope; never persist the full payload in the receipt.
- [x] Detect eventId reuse with changed payload, tenant, operation, correlation or schema metadata as an identity conflict.
- [x] Commit receipt creation, bounded admission counters and MongoDB-local business effects in one transaction; only a final PROCESSED receipt can be acknowledged as a duplicate.
- [x] Enforce consumer-wide and tenant-scoped per-window admission limits; rejected events leave no receipt or charged quota.
- [x] Enforce hard lifetime receipt capacity per consumer and per tenant; permanent receipts cannot grow beyond the configured cap. Capacity is released only when an eligible TTL receipt is transactionally purged.
- [x] Calculate admission windows, receipt timestamps and expiry using MongoDB server time; purge rechecks expiry against server time to prevent worker clock skew from deleting early.
- [x] Require explicit tenant identity for consumers whose policy enables tenant enforcement.
- [x] Bound the canonical envelope size before opening a transaction.
- [x] Add versioned per-consumer retention policy; TTL must exceed the maximum redelivery/manual-replay window by at least 60 seconds.
- [x] Keep PERMANENT receipts compact and durable; TTL receipts are purged only when PROCESSED and expired. Admission buckets alone use a MongoDB TTL index. Separate compact capacity counters enforce both per-window ingestion rate and maximum lifetime receipt count; a capacity rejection backpressures the consumer instead of deleting deduplication evidence.
- [x] Add non-destructive collection/index migration; report legacy receipt count without copying or deleting unverifiable historical receipts.
- [x] Preserve the existing `MongoDomainEventInboxService` and `domain_event_inbox` collection as a compatibility surface; do not silently switch consumers or lose old dedupe history.
- [x] Add replica-set integration coverage for duplicate races, rollback, changed-payload attacks, tenant spoofing, quotas, oversized envelopes and guarded purge.
- [ ] Reconcile legacy receipt history and explicitly migrate each consumer before switching it to the shared Inbox.
- [ ] Add per-consumer production policies and operational quota/retention metrics before enabling real consumers.
- **Gate:** old and shared paths must never process the same logical consumer concurrently; duplicate deliveries cannot duplicate local effects; quota rejection must not create receipts or consume persistent quota.

### Phase 4 — Audit Engine
- [x] Introduce append-only storage port and durable MongoDB adapter.
- [x] Define canonical byte representation before signing.
- [x] Add HMAC key version, key rotation and historical verification.
- [x] Add transactional hash chaining, stream sequence and tail-truncation detection.
- [x] Add bounded integrity verification with explicit complete/incomplete result.
- [x] Add non-destructive collection/index migration.
- [ ] Add module/action-specific detail allowlists and policy snapshots before production writers are enabled.
- [x] Add asynchronous AWS KMS ECDSA signing adapter and legacy HMAC verification compatibility.
- [x] Add AWS S3 Object Lock Compliance checkpoint storage adapter and conditional idempotent writes.
- [x] Add MongoDB-transactional checkpoint outbox and lease/fencing delivery worker.
- [x] Add a bounded independent S3 ListObjectVersions/GetObjectVersion verifier with delete-marker, version, sequence, hash-chain, signature, checksum and Compliance-retention checks plus database-head comparison. Live AWS wiring and smoke tests remain deployment gates.
- [ ] Provision AWS KMS/S3 resources, IAM policies, application wiring and live AWS smoke tests.
- [ ] Add checkpoint-lag admission gate for sensitive mutations and database-role provisioning.
- [ ] Define and test fail-closed/best-effort policy for every mutation class; add authorized read/export controls.
- **Gate:** tampering is detected; key rotation preserves historical verification; audit failure policy is explicit for each mutation class; external checkpoint and least-privilege DB boundary are rehearsed.

### Phase 5 — Seller Application migration
- Adapt Seller Application to shared envelope, operation, attempt, outbox and audit ports.
- Preserve current event IDs, lifecycle semantics, replay behavior and tombstone guarantees.
- Use a migration/compatibility adapter; do not dual-publish to two independent outboxes.
- Compare old/new operational views before removing legacy implementation.
- **Gate:** full Seller Application lifecycle, concurrency, replay, retention and outage suites pass without weakening assertions.

### Phase 6 — Operational control plane
- Add authenticated operational queries, alerts, replay approvals and integrity verification.
- Enforce tenant/actor scoping, pagination caps and payload-free responses.
- Add metrics and alert thresholds from measured baselines.
- **Gate:** unauthorized cross-tenant access and unsafe replay tests pass; metrics have bounded cardinality.

### Phase 7 — Product and future module adoption
- Publish integration guide and event contract conventions.
- Migrate one module at a time, starting with a low-risk producer/consumer.
- Require module-owned payload schemas and explicit ownership of side effects.
- **Gate:** no module imports another module's infrastructure implementation.

### Phase 8 — Production readiness
- Load, soak, chaos and backup/restore testing.
- Index and migration rehearsal on production-sized data.
- Retention/archive and disaster-recovery runbooks.
- Security review, key custody, alert ownership and on-call procedures.
- **Gate:** documented SLOs, tested recovery objectives, operational runbooks and rollback plan approved.

## 7. Required test matrix

- Contract: malformed IDs, unknown fields, unsupported versions, invalid payloads, schema duplication and upcasting.
- Atomicity: mutation rollback also removes outbox append; commit persists both.
- Concurrency: competing claimants, lease expiry, fencing token replacement and stale acknowledgement.
- Delivery: publish accepted then process crashes before ack; event is redelivered with same eventId.
- Inbox: simultaneous duplicates, transaction abort, side-effect rollback and identity conflict.
- Retry: transient/permanent classification, exponential cap+jitter, terminal FAILED and manual replay.
- Audit: allowlist/redaction, canonicalization, tamper detection, key rotation, append-only behavior and access isolation.
- Operations: Mongo outage/recovery, Redis outage independence where applicable, shutdown, restart, poison event and retention race.
- Security: tenant isolation, actor authorization, replay throttling, no payload leakage, no raw exception leakage.
- Performance: throughput, bounded memory, queue age, DB index use and P50/P95/P99.

## 8. Production constraints and explicit non-goals

- No exactly-once delivery claim.
- No external side effect inside a MongoDB transaction.
- No generic event payload serialization from domain entities.
- No automatic replay of terminal FAILED events.
- No destructive retention based only on age.
- No event payload in operational alert responses.
- No shared abstraction that leaks Seller Application terminology into the kernel.
- No production-ready claim until all phase gates and operational readiness checks pass.

## 9. Event retention policy

Every event schema registration must provide an explicit, versioned retention policy. The registry supports `TTL` and `PERMANENT` modes and an arbitrary-precision decimal `retentionScore` stored as a string (up to 128 digits to avoid numeric precision loss and unbounded-input abuse). The score is metadata for future storage-tiering/retention prioritization; it never overrides the mode, expiry, legal hold or delivery-safety guards.

- `User.LoginRecorded`: a short TTL policy (for example, 30 days) is appropriate after the security/operational purpose and applicable legal requirements are assessed.
- `Order.Created` and legally required order lifecycle evidence: `PERMANENT`, with no expiry timestamp. This is a conservative technical default, not a claim that every jurisdiction requires infinite retention; legal retention, privacy erasure and accounting obligations must be reconciled before production use.
- `TTL` is calculated from the event's `occurredAt` and snapshotted into the outbox row at append time. Changing a registry policy does not retroactively shorten existing records.
- A legal hold blocks deletion. `PERMANENT` blocks deletion. `PENDING`, `PROCESSING` and `FAILED` block deletion. Only `PUBLISHED` + expired `TTL` + no legal hold is eligible for explicit purge.
- MongoDB TTL indexes are intentionally forbidden for outbox data: TTL deletion is asynchronous and cannot check delivery state, leases, legal holds or dependent cleanup.
- Purge is an explicit bounded worker operation with a guarded delete predicate; it is not performed during event publication.

The policy must be selected by the event owner at schema registration, not inferred from payload contents. No implicit default policy is allowed.

## 10. Current implementation boundary

Phase 0 contracts, Phase 1 persistence, and the initial Phase 2 dispatcher/retry engine are present on this branch. The Mongo adapter requires the business mutation and outbox append to share one active MongoDB transaction/session. Claim + attempt creation and delivery completion + Outbox state transition are also transactional. Existing Seller Application embedded outbox remains unchanged and is not dual-published or migrated. The dispatcher is not yet automatically wired into application lifecycle, and a production transport adapter, end-to-end broker crash-window proof, Mongo outage/reconnection tests, operational metrics and deployment runbook remain outstanding. The shared Inbox adapter and policy controls now exist, but legacy receipt reconciliation and per-consumer cutover are still gated; the existing Inbox collection remains active. A green CI run is necessary but does not alone establish production readiness.

## 11. Phase 4 — Shared append-only Audit Engine

The shared Audit Engine now provides:
- An append-only persistence port; append requires the caller's active MongoDB transaction/session so PRE_COMMIT_INTENT or COMMITTED evidence can share the business mutation boundary.
- A MongoDB implementation with per-tenant/per-module stream identity, monotonically increasing sequence, SHA-256 record hash, previous-record hash, and HMAC-SHA256 signature.
- Atomic stream-head advancement and record insertion in the same transaction. Concurrent writers serialize through MongoDB transaction write conflicts; unique stream/sequence and auditId indexes are final integrity guards.
- Stable auditId idempotency: same ID and identical canonical content returns the original row; reusing an ID for different content is an explicit identity conflict.
- A key-provider contract with explicit key IDs. Each row stores its signing key ID; historical verification resolves the exact old key. Rotation changes only the active signing key and does not rewrite historical evidence.
- Constant-time signature comparison, canonical sorted-key serialization, bounded verification pages, explicit complete status, sequence-gap detection, tail-deletion detection against the stream head, record-hash verification and signature verification.
- Non-destructive collection/index migration. No existing Seller Application audit data is copied, rewritten or deleted.

### Key custody and database trust boundary
- Production must inject an AWS KMS-backed AuditCryptoProvider; the shared engine never reads JWT_SECRET, Seller Application's legacy environment key, or an implicit fallback.
- Retain historical verification keys for at least the approved retention/legal-hold lifetime of every record signed by that key. Losing an old key makes those records unverifiable; rotating does not mean deleting old keys.
- The API database principal should have insert and narrowly scoped find access on shared_audit_records, plus minimum required stream-head update permission. It must not have update/remove permission on shared_audit_records. Migration/index creation should use a separate deployment principal.
- MongoDB collection immutability and Mongoose immutable flags are not a security boundary against database administrators. Signatures detect unauthorized edits while the signing key remains protected; a privileged attacker who can delete both records and stream heads can truncate history. The AWS S3 checkpoint adapter and transactional delivery outbox are implemented, but independent checkpoint verification, production AWS wiring and the checkpoint-lag admission gate remain production gates.
- The engine exposes no public audit-history endpoint. Read authorization, tenant/actor scoping, export approval and operational control-plane APIs remain separate gates; raw audit rows and signatures must not be exposed to ordinary API responses.

### Evidence semantics and failure policy
- PRE_COMMIT_INTENT proves only that the application attempted an operation; it is not proof that the mutation committed.
- COMMITTED evidence must be appended in the same transaction as the business mutation. If the audit append fails, the transaction must abort for mutation classes whose policy requires durable evidence.
- HTTP_OUTCOME is supplemental post-response evidence and cannot be atomically coupled to the completed HTTP response; its loss must be surfaced by a bounded operational signal and must never be misrepresented as a committed business fact.
- The shared store is a primitive, not a blanket policy: each mutation class must explicitly declare fail-closed versus best-effort behavior before integration.

### Phase 4 validation gate
- Replica-set integration tests cover transaction rollback, concurrent appends, gap-free sequence allocation, stable auditId idempotency, cross-version key rotation, record tampering, signature tampering, bounded verification semantics and tail truncation detection.
- Existing Seller Application audit remains on its current collection and key until a separately reviewed migration proves event mapping, historical verification, key custody, operational parity and rollback.

## Redis Streams transport and worker operations

The transport adapter publishes a validated, immutable event envelope using Redis Streams \`XADD\`. The stream entry carries the stable \`eventId\` and serialized envelope; delivery-attempt identity remains in MongoDB and is never substituted for the logical event identity. The publisher does not trim or expire stream entries.

The dispatcher runs as a separately supervised process. Its worker entrypoint:
- uses bounded claim concurrency, batch size, publish timeout and lease duration;
- leaves MongoDB persistence errors visible and retries the worker loop with capped exponential backoff, allowing the Mongoose connection to recover without a hot loop;
- emits structured aggregate counters for published, retry-scheduled, failed, lease-lost and dependency-error outcomes without logging event payloads;
- advances a health heartbeat only after MongoDB and Redis health checks succeed; and
- handles SIGINT/SIGTERM and closes Redis/MongoDB connections gracefully.

The Docker Compose worker is opt-in through the \`event-dispatcher\` profile. This prevents application startup from silently enabling a new publisher. Outbox schema migration remains an explicit pre-deployment operation and the worker does not create indexes on startup.

### Delivery and durability semantics

This is an at-least-once transport. Broker acceptance and Outbox acknowledgement cannot be made one atomic transaction across Redis and MongoDB. A crash between those operations necessarily creates an ambiguous outcome: recovery republishes the same \`eventId\` under a fresh \`attemptId\`. The consumer's transaction-bound Shared Inbox is the deduplication boundary for business effects.

The local Compose Redis configuration uses AOF \`appendfsync always\`, so the server fsyncs before replying to an acknowledged write. This improves the local broker acceptance guarantee at a throughput/latency cost. Production Redis must be configured and tested for equivalent persistence and failover guarantees. AOF \`everysec\` is weaker and can lose recently acknowledged writes after a host-level power failure. The Outbox remains the authoritative producer-side record.

No consumer-group, pending-entry recovery, per-consumer lag, or stream archival policy is enabled by this publisher. Those are mandatory gates before production consumers are attached. Stream trimming or TTL must not be introduced until all consumer completion and replay horizons are proven.


## 12. Phase 5.5 — AWS-backed Audit protection (in progress)

The AWS-backed implementation currently includes:

- `AwsKmsAuditCryptoProvider`: asymmetric `ECC_NIST_P256` / `SIGN_VERIFY` signing through AWS KMS `Sign` with `ECDSA_SHA_256`. The adapter pins public-key material and KMS metadata, verifies locally, checks the returned key ARN/algorithm, and applies an abortable signing timeout. No local secret fallback exists.
- `CompositeAuditCryptoProvider`: permits historical HMAC verification while new records use KMS. Signature algorithm metadata is stored with new Audit records; legacy records without that field retain their original signed-byte representation.
- `AwsS3ImmutableAuditCheckpointStore`: deterministic stream/sequence object keys, SHA-256 stream identifier pseudonymization, conditional `If-None-Match: *`, explicit Compliance retention and checksum. Ambiguous retries are accepted only after exact body, version and retention verification.
- `MongoAuditCheckpointOutbox`: checkpoint intent is enqueued in the same MongoDB transaction as the Audit record and stream head. Active capacity is bounded to 100,000 by default and guarded by a consistency-checked ledger.
- `AuditCheckpointDeliveryWorker`: bounded claims, lease/fencing, at-least-once delivery, capped full-jitter retry and DEAD state. The host starts it under its own supervised lifecycle; module registration does not silently start a worker.

The outbox guarantees a durable checkpoint intent, not an already completed S3 write at business-transaction commit. Production must define a maximum checkpoint lag and fail-closed admission policy for sensitive mutation classes. A DEAD checkpoint is a critical integrity incident.

Still outstanding before production acceptance:

1. Provision the asymmetric KMS key and Object Lock bucket in AWS; use workload identity and least-privilege roles, preferably with the checkpoint bucket in a separate security account.
2. Add the live AWS SDK composition adapter and verify bucket versioning/Object Lock configuration at runtime.
3. Add independent S3 latest-checkpoint discovery and verification against MongoDB stream heads, including rollback, missing checkpoint, hash mismatch and retention tampering.
4. Add a checkpoint-lag health/admission gate and connect DEAD/lag states to Reliability Signals, metrics and alerts.
5. Add real AWS smoke tests and heavy fault-injection for KMS timeout/outage, S3 timeout/conditional conflicts, worker crash after S3 success, MongoDB outage and prolonged recovery.
6. Provision DB least-privilege roles and rehearse key rotation, key disablement and historical verification.

No business module has been connected to this infrastructure.


### Phase 5.5 — AWS integrity verification and resilience (in progress)
- [x] Add independent S3 Object Lock version-history verification with bounded pagination and bounded checkpoint reads.
- [x] Detect Delete Markers, duplicate object versions, missing sequence numbers, stale/non-latest versions and malformed checkpoint objects.
- [x] Verify canonical checkpoint bytes, SHA-256 object checksum, stream identity, previous-hash continuity, KMS/HMAC signature and Compliance retention metadata.
- [x] Compare the latest external checkpoint against a caller-supplied MongoDB stream head to detect database rollback, missing external anchors and hash divergence.
- [ ] Wire the verifier to real AWS SDK v3 ListObjectVersions/GetObject/GetObjectRetention operations under a separately scoped read-only IAM role.
- [ ] Provision and rehearse AWS KMS/S3 resources, IAM policies, key rotation and live AWS failure scenarios.
- [ ] Add checkpoint-lag admission policy for sensitive mutation classes; fail closed when the configured anchoring freshness/continuity requirement is not met.
- [ ] Remove application roles' ability to update/delete Audit records; provision separate API, Worker, verifier and migration database roles.
- [ ] Exercise KMS outage, S3 outage, ambiguous PutObject response, S3 pagination interruption, delete-marker injection, MongoDB rollback and recovery with real fault injection.
- **Gate:** no production writer is enabled until the host wiring, IAM boundary, external verifier, checkpoint freshness policy and failure-mode behavior are independently exercised.

## 7. Security audit hardening and event adoption boundary

### Transactional event + audit append

`TransactionalEventAuditAppender` is the prepared producer boundary for modules adopting the shared kernel. A producer must:

1. Start the business MongoDB transaction.
2. Apply the aggregate mutation using that transaction's `ClientSession`.
3. Build a versioned event from an allowlisted domain-fact payload.
4. Build a typed audit record from trusted actor/context data.
5. Call `TransactionalEventAuditAppender.append(event, auditRecord, session)` before commit.
6. Commit once; only post-commit workers may publish the event or external checkpoint.

The appender validates the registered event schema and requires exact agreement on module, tenant, operation and correlation identities. It passes the same active session to both the shared event outbox and append-only audit store. It does not start/commit transactions and does not perform network I/O. If either append fails, the caller must abort the enclosing transaction. Event delivery and external audit checkpointing remain asynchronous and at-least-once.

### Security boundaries

- Audit detail objects reject normalized credential-bearing keys including API/private/access/session keys, authorization, cookies, credentials, bearer tokens, secrets, OTPs and personal contact/document identifiers. This is a key-name guard, not semantic DLP: producers must still use per-event allowlists and must never place secrets or personal data inside arbitrary string values.
- Audit stream identity is derived only from the validated module and trusted tenant scope; it is not accepted from event payloads.
- `verifyStream` reports tampering, sequence gaps and invalid signatures. A bounded verification page is not proof of whole-stream integrity; callers must require `complete: true` for a full-stream acceptance decision.
- AWS KMS signing and S3 Object Lock checkpoint adapters remain optional infrastructure boundaries. The transactional appender does not activate them or make an AWS call.
- Existing Seller Application lifecycle audit middleware/service is still a legacy, separate HMAC-backed path. Its HTTP audit write is currently best-effort and is not atomically coupled to the shared event outbox. Do not claim parity or switch producers until a dedicated migration proves transaction-bound coverage, failure semantics, read authorization and rollback behavior.
- No business module is wired to the new appender by this change. Adoption must be performed module-by-module behind explicit feature gates, beginning with Seller Application only after its existing embedded outbox and lifecycle audit parity is demonstrated.

### Acceptance tests added

The focused contract tests cover identity mismatch rejection, reuse of the exact caller-owned transaction session, refusal outside a transaction, and normalized secret-key rejection. They do not substitute for MongoDB replica-set integration tests or live KMS/S3 acceptance.


### Shared AWS facade composition

The AWS-backed EventAudit persistence adapters are transport/domain adapters only. They do not create AWS SDK clients or import AWS SDK commands. `Persistence/AwsSharedFacadeAdapters.ts` is the explicit composition bridge:

- `createAwsKmsAuditCryptoProvider` loads pinned public verification keys through the exported `AwsKmsService` facade and delegates digest signing to that same facade. Historical public keys remain explicitly configured for signature verification during key rotation.
- `createAwsS3AuditCheckpointAdapters` maps checkpoint writes, reads, Object Lock retention, bucket readiness and version listing to the exported `AwsS3Service` facade.
- The bridge translates transport DTOs only. Hash-chain semantics, signature policy, immutable-key conflict decisions and full-chain verification remain in EventAudit.
- The application composition root must register `AwsModule` once and pass its exported service instances to these factories. `SharedAuditModule` must remain unaware of `AwsModule`; callers explicitly compose both modules and inject the resulting crypto provider and checkpoint publisher.
- Business modules and EventAudit adapters must not import AWS SDK clients or instantiate credentials. LocalStack and AWS runtime selection remains exclusively owned by `Shared/Aws`.

The facade bridge contract tests are included in `pnpm run test:shared-event-audit`. They validate mapping with facade doubles; they are not the LocalStack end-to-end acceptance test. Real AWS IAM, Object Lock Compliance and production identity acceptance remain separate operational gates.


## Runtime composition in the NestJS application

The application root conditionally registers `SharedAuditAwsCompositionModule` when
`AUDIT_AWS_ENABLED=true`. This composition module registers one `AwsModule` instance,
then supplies its exported `AwsKmsService` and `AwsS3Service` facades to
`SharedAuditModule.registerAsync`. The EventAudit module itself has no AWS import and
continues to own signing policy, checkpoint format, immutable-write semantics, and
verification rules.

The KMS public keys are loaded during module initialization. The configured active key
must also be present in the verification-key list so historical signatures remain
verifiable during key rotation. The S3 checkpoint publisher is built from the shared
facade adapters. A lifecycle provider starts the bounded checkpoint outbox worker on
module initialization and aborts/awaits it during application shutdown.

The integration is opt-in because this repository does not contain real KMS key ARNs
or a provisioned checkpoint bucket. Set `AUDIT_AWS_ENABLED=true` only after the
selected provider is ready. Local development may explicitly select
`AUDIT_AWS_MODE=localstack` with `AWS_ENDPOINT=http://localhost:4566`; production
must select `AUDIT_AWS_MODE=aws` and cannot use a custom endpoint. AWS mode relies
on the SDK default credential chain (prefer workload identity/IAM roles); no static
AWS access keys are introduced. Missing required integration configuration fails
environment validation rather than silently falling back.
