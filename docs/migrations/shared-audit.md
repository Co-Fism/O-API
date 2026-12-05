# Shared Audit Engine — Migration and Integration Guide

## Status and scope

The shared append-only Audit Engine is implemented as an infrastructure primitive. It is not yet wired into Seller Application or exposed through an operational read API. Existing Seller Application lifecycle audit records remain in their current collection and continue using their existing key until a separately reviewed cutover.

## Provisioning

1. Provision MongoDB as a replica set or sharded cluster; append requires transactions.
2. Run `MONGO_URI=<deployment-uri> pnpm run migrate:shared-audit` with a deployment-only database principal. This provisions the signed Audit collections plus the bounded external-checkpoint outbox and its capacity ledger.
3. For AWS production signing, provision an asymmetric KMS key with key spec `ECC_NIST_P256` and signing usage. Grant the writer role only `kms:Sign` on the exact key ARN. Export its public key with `GetPublicKey` and pin the DER/SPKI or PEM public material plus the returned `KeySpec`, `KeyUsage` and `SigningAlgorithms` metadata in verifier configuration. Inject `AwsKmsAuditCryptoProvider`; its signing operation must call AWS SDK v3 `KMSClient.send(new SignCommand(input))`. Private key material never enters this process. Keep historical public keys available for verification. During migration, use `CompositeAuditCryptoProvider` with the legacy HMAC verifier and active KMS signer.
4. Register `SharedAuditModule.register(cryptoProvider, { checkpointPublisher, checkpointWorkerOptions })` in the Nest application after the Mongoose connection is configured. The publisher should wrap `AwsS3ImmutableAuditCheckpointStore`; supplying it enables transaction-bound checkpoint enqueue. Start the exported `AuditCheckpointDeliveryWorker` under the host's supervised worker lifecycle. Do not register it with `StaticAuditKeyring` in production.
5. Configure the API database principal to insert/find audit records and update only the stream-head collection. It must not update/delete records. Use a separate deployment principal for collection/index migrations.
6. Back up and retain historical key versions. Never remove a verification key while records signed by it remain subject to retention or legal hold.

Do not use `StaticAuditKeyring` as a production key custody system. It is intended for tests and controlled local use.

## Evidence boundary

- `PRE_COMMIT_INTENT`: append in its own durable transaction before attempting the business mutation. It proves intent/attempt only, not that the mutation happened.
- `COMMITTED`: append inside the exact MongoDB transaction/session that commits the business mutation. If the audit append fails, abort the mutation for every operation class whose policy requires committed evidence.
- `HTTP_OUTCOME`: append after response completion. It is supplemental and cannot be atomic with the already completed HTTP response; failure must be reported through a bounded operational signal.
- `DELIVERY_ATTEMPT`: use only for a real delivery execution and preserve eventId/operationId/attemptId semantics.

Every record must use an explicitly reviewed action and a module-owned details allowlist before production adoption. The generic contract rejects known sensitive key names, but it cannot infer whether arbitrary free-text values contain personal or confidential data.

## Transactional append example

```ts
const record = createAuditRecord({
  operationId,
  correlationId,
  module: 'SellerApplication',
  action: 'seller_application.approved',
  evidenceType: 'COMMITTED',
  outcome: 'SUCCEEDED',
  actorId,
  details: { applicationRef, resultingRevision },
});

const streamId = createAuditStreamId(record);
await connection.transaction(async session => {
  await applicationCollection.updateOne(
    { _id: applicationId, revision: expectedRevision },
    { $set: { status: 'APPROVED' }, $inc: { revision: 1 } },
    { session },
  );
  await auditStore.append(record, streamId, session);
});
```

The mutation's compare-and-set predicate, the actual domain constraints and all local effects remain the owning module's responsibility. Do not call external services inside this transaction; represent remote effects with an Outbox event.

## Integrity verification

`verifyStream(streamId, { afterSequence, limit })` returns:
- `valid`: every checked row passed canonical record hash, previous-hash continuity and HMAC verification.
- `complete`: the requested suffix reached the current stream head. A page that hits its limit reports `complete: false`, even when the scanned rows are valid.
- `firstInvalidSequence` and a normalized reason when integrity fails.

A full-stream verification starts at sequence zero. A suffix verification trusts the prior row's hash as its starting anchor and does not claim to re-verify that prior row. Preserve this distinction in operational reporting.

## Known trust boundary and remaining production gates

HMAC protects against modification by parties that cannot access the signing key. The in-database stream head detects ordinary tail deletion, but a database administrator able to rewrite both the record collection and stream-head collection could truncate the entire chain. Periodically export signed stream-head checkpoints to independently controlled immutable storage/WORM or a separate checkpoint service before claiming administrator-level tamper evidence.

The following are not enabled by this guide:
- AWS KMS signing adapter code is available; account provisioning, IAM policy deployment, key rotation automation, alarms and production wiring remain deployment gates.
- External immutable stream-head checkpointing.
- Strict module/action detail-policy registry and per-action allowlist enforcement.
- Tenant/actor-authorized audit reads, export approval, and operational control plane.
- Seller Application historical audit migration and rollback.
- Mutation-class-specific fail-closed/best-effort decisions.

Do not enable production writers until those gates are reviewed and tested for the relevant operation classes.


## AWS KMS signing contract

- Use an asymmetric KMS key with `ECC_NIST_P256` and `SIGN_VERIFY` usage; symmetric keys are not accepted.
- The adapter sends SHA-256 digests using `MessageType: DIGEST` and `SigningAlgorithm: ECDSA_SHA_256`.
- Configure the exact key ARN (not an alias) as the active key ID. The KMS response key ARN and signing algorithm are checked before a signature is accepted.
- Configure public keys returned by `GetPublicKey` for every historical KMS key ID. Verification is local and does not require KMS availability; public keys are not secrets.
- Keep old HMAC verification material available through a separate legacy verifier until every HMAC-signed record has passed the approved retention/legal-hold horizon.
- KMS unavailability is a hard signing failure. There is no local-key fallback, unsigned append, or alternate application-secret fallback.
- The repository intentionally does not bundle AWS SDK clients or credentials. The host composition root owns SDK client construction, credential-chain selection, region, retries, network timeouts and IAM role assignment, then injects the narrow `AwsKmsSignOperation`. Use workload identity/instance/task roles; do not embed long-lived AWS credentials.


## AWS S3 immutable checkpoint contract

- Use a dedicated, versioned S3 bucket with Object Lock enabled. The adapter refuses to publish unless the host's bucket-readiness probe confirms both versioning and Object Lock.
- Every checkpoint object is written with `If-None-Match: *`, `ObjectLockMode: COMPLIANCE`, an explicit retain-until date, and an SHA-256 checksum.
- Object keys are deterministic per stream and sequence, but expose only a SHA-256 digest of the stream identifier; the checkpoint body also stores only that digest, not tenant-bearing stream names. A retry after an ambiguous successful PutObject performs a read-back and accepts the existing object only when its bytes, version ID, Compliance mode and retention horizon match exactly. A conflicting object is a critical integrity error.
- The writer role must not have `s3:DeleteObject`, `s3:DeleteObjectVersion`, `s3:PutLifecycleConfiguration`, or permissions to weaken bucket versioning/Object Lock. A separate security-account role owns bucket configuration. Conditional writes prevent overwrite of the current version; delete-marker creation must also be denied.
- Compliance mode prevents deletion or shortening retention of a protected object version during its retention period, including by the account root user. Object Lock requires bucket versioning. See AWS documentation: Object Lock configuration and conditional writes.
- Prefer a separate AWS account for the checkpoint bucket. Keep the writer permission to `s3:PutObject` on the exact checkpoint prefix; give a separate verifier role read and retention-inspection permissions only.
- The S3 adapter is a storage primitive. It is not yet the transactional publisher: the next implementation step must add a MongoDB-transactional checkpoint outbox and a bounded, lease-fenced delivery worker. Do not claim external anchoring is active until that worker and independent verification are integrated and tested.

The KMS Sign operation is bounded by a configurable 100–30,000 ms timeout (5,000 ms default). The SDK callback must pass the supplied AbortSignal to `KMSClient.send` so timed-out requests are cancelled rather than left running inside the MongoDB transaction.


## Transactional external checkpoint delivery

When a checkpoint publisher is supplied to `SharedAuditModule.register`, each new signed Audit append also enqueues a metadata-only checkpoint intent in the same MongoDB transaction as the Audit record and stream head. A transaction rollback therefore cannot leave an orphaned checkpoint request, and a committed Audit record cannot omit its corresponding outbox intent.

The delivery worker is deliberately not started automatically by Nest module initialization. The host must run it under a supervised process lifecycle with an AbortSignal. Delivery is at-least-once: if S3 accepted a PutObject but the worker lost the response or failed before MongoDB completion, the next claim repeats the same stream/sequence object key. The S3 adapter reads back and compares the existing object before treating that retry as published.

The checkpoint outbox is bounded to 100,000 active intents by default. Its capacity ledger is transactionally incremented/decremented and must match the active row count; a mismatch fails closed. Do not change the configured maximum without a reviewed migration and matching application configuration. Monitor PENDING, PROCESSING and DEAD counts and alert on oldest pending age. A DEAD checkpoint means the corresponding Audit record is not externally anchored and must be treated as a critical integrity incident.

This is an asynchronous anchor. The Mongo transaction guarantees a durable intent, not that S3 has already accepted the checkpoint at business-commit time. Production acceptance therefore also requires an explicit maximum checkpoint lag policy and a fail-closed admission gate for sensitive mutation classes. That gate and external rollback verification remain follow-up acceptance items; do not claim zero-window external anchoring until they are implemented and rehearsed.

## Independent S3 checkpoint verification

AwsS3AuditCheckpointVerifier verifies a stream using a read-only AWS identity, independently of MongoDB writes:

- The list operation must call ListObjectVersions with the exact bucket and hashed stream prefix, preserving both KeyMarker and VersionIdMarker until pagination completes.
- Any Delete Marker, duplicate object version, missing sequence, non-latest version, malformed object key or repeated pagination cursor is an integrity failure.
- The version read operation must fetch the exact listed VersionId, request ChecksumMode: ENABLED on GetObject, and combine the response with GetObjectRetention. It must return bounded object bytes, ChecksumSHA256, version ID, retention mode and retain-until date.
- The verifier caps each checkpoint body at 16 KiB by default (configurable only up to 64 KiB), caps the total scan at 10,000 checkpoints by default (maximum 100,000), checks the SHA-256 checksum, canonical JSON shape, stream hash, sequence continuity, previous-hash chain, Compliance retention and KMS/HMAC signature.
- A bounded scan returns complete: false; callers must never treat that as a successful full-history verification.
- Supply the independently read MongoDB stream head as expectedHead. The verifier reports an external checkpoint behind the database, a database head behind the external checkpoint (rollback), or a same-sequence hash mismatch.

The verifier's operation callbacks should wrap AWS SDK v3 ListObjectVersionsCommand, GetObjectCommand and GetObjectRetentionCommand. The GetObject callback must stream the body into a bounded buffer and abort once the configured byte limit is exceeded; do not buffer arbitrary S3 object sizes before the verifier can check them.

Recommended IAM separation:
- Checkpoint writer: s3:PutObject, s3:PutObjectRetention, and only the narrowly required read/retention permissions for resolving an ambiguous conditional write. Restrict resources to the dedicated checkpoint prefix.
- Independent verifier: s3:ListBucketVersions restricted to the checkpoint prefix, plus s3:GetObjectVersion and s3:GetObjectRetention on that prefix. It must not have write or delete permissions.
- Bucket/security administrator: separately controlled role for bucket versioning, Object Lock configuration, retention policy and policy changes. The application writer must not be able to weaken these controls.
- Explicitly deny s3:DeleteObject, s3:DeleteObjectVersion, lifecycle-policy mutation and Object Lock/versioning configuration changes to application roles. Use a separate AWS account for the checkpoint bucket where feasible.

The code-level verifier is not proof that the live bucket, IAM policy or SDK callback is correct. Production acceptance still requires a live AWS smoke test, an independent verifier identity and a rehearsed rollback/tamper exercise.