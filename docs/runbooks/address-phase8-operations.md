# Address Phase 8 — Operational Recovery Runbook

## Scope and invariants

This runbook covers Address creation, User sender-profile completion, token/session recovery, EventAudit reliability, and MongoDB recovery.

- Address owns the address aggregate and country-policy runtime.
- User owns canonical identity, sender-profile completion, session revocation, and token issuance.
- Order owns immutable checkout/shipping snapshots. Historical Orders must not be rewritten during Address recovery.
- EventAudit owns transactional Outbox and committed audit records.
- PCC is not a runtime dependency for Address.
- Do not repair production state with direct database edits. Use the supported API and approved recovery tooling.

## Outcome classification

| Outcome | Meaning | Required operator/client action |
|---|---|---|
| Confirmed success (HTTP 201) | Aggregate, receipt and EventAudit append committed | Store returned Address ID; no retry needed |
| Known rejection (HTTP 4xx) | Request was rejected before commit | Correct the request; use a new key only for a new logical request |
| `ADDRESS_IDEMPOTENCY_KEY_REUSED` (HTTP 409) | Same owner reused a key with a different payload | Stop; client must not mutate the original request under that key |
| `ADDRESS_PERSISTENCE_UNAVAILABLE` (HTTP 503) | MongoDB could not establish a session or execute the transaction | Restore MongoDB connectivity, then retry the exact same payload with the same `Idempotency-Key` |
| `ADDRESS_CREATE_OUTCOME_INDETERMINATE` (HTTP 503) | The server cannot yet prove whether the transaction committed | Retry the exact same payload with the exact same `Idempotency-Key`; never generate a new key |
| `ADDRESS_PROFILE_COMPLETED_RETRY_REQUIRED` (HTTP 503) | User profile completion/session revocation happened, but Address/EventAudit did not finish | Use the returned replacement access token and retry with the same key |
| Redis/session dependency failure | Token validity cannot be established | Fail closed; restore Redis, then authenticate through OTP; never lower a token version manually |
| EventAudit append failure | Aggregate transaction must not be reported as committed | Restore EventAudit dependency and retry with the same key |

## Lost response and token recovery

1. Preserve the original UUID `Idempotency-Key` and request payload.
2. If the response includes a replacement `accessToken` and retry code, use that token and retry the same request with the same key.
3. If the response itself was lost after sender-profile completion, the old sessions may already be revoked and the replacement token may not have reached the client. Authenticate again through the supported OTP flow.
4. Retry the original Address create request with the same key. The durable receipt returns the committed Address instead of creating another aggregate.
5. If the result remains indeterminate, preserve the correlation ID and escalate. Do not query or mutate production collections manually.

The receipt is stored with the Address aggregate in the same MongoDB transaction as the Outbox/Audit append. It must not be independently TTL-expired. Any retention or hard-delete policy must preserve replay protection and be reviewed with backup/retention owners.

## Dependency and log triage

- Start with the correlation ID and sanitized error code.
- Check MongoDB replica-set health and transaction availability.
- Check Redis reachability and token-version operations. Redis uncertainty is not permission to accept an unverified token.
- Check EventAudit append/Outbox commit health.
- Do not include or paste full names, phone numbers, street addresses, postal codes, OTPs, access tokens, refresh tokens, or raw request bodies into logs or incident tickets.
- The raw Idempotency-Key is not an authentication credential, but should not be logged; retain the correlation ID for diagnosis instead.
- Never mark an unknown result as successful in logs or metrics. Record it as indeterminate until a receipt lookup or same-key retry proves the outcome.

## Backup and restore drill

### CI drill

The mandatory `test:address-backup-restore` test uses MongoDB Database Tools against an isolated `*_test` database. It:

- creates a synthetic Address record with an idempotency receipt;
- runs `mongodump` to an archive inside the ephemeral MongoDB test container;
- restores into a separate randomly named test database without `--drop`;
- verifies the aggregate, receipt fingerprint, and partial unique idempotency index;
- removes only the synthetic source fixture and isolated restore database.

This is a collection-level CI drill, not a production point-in-time backup.

### Automated replica-set oplog recovery drill

The mandatory `test:address-backup-oplog-recovery` suite runs against the isolated three-member CI replica set. It creates a uniquely named synthetic collection inside the `*_test` database, performs a full-deployment `mongodump --oplog` while a concurrent writer changes an atomic sequence/checksum pair, and restores the archive with `mongorestore --oplogReplay` into a fresh three-member recovery replica set. It verifies the complete fixture, a valid atomic state, and restored secondary indexes. Cleanup is restricted to the unique synthetic collection and the ephemeral recovery node.

This verifies the backup toolchain and oplog replay path under concurrent writes. It is still an isolated CI rehearsal: it does not prove production backup scheduling, encryption, off-site retention, recovery-cluster capacity, RPO/RTO, or production cutover readiness.

### Production backup and restore controls

1. Verify the target is the intended replica set and the backup destination is access-controlled and encrypted at rest.
2. Take a full replica-set backup using the approved backup schedule and an oplog-consistent archive. Do not substitute the CI collection-level drill for a production backup.
3. Record the backup timestamp, source replica-set identity, archive checksum, and retention expiry without recording PII.
4. Restore to an isolated recovery cluster first. Use the matching MongoDB Database Tools version and oplog replay when the archive includes oplog data.
5. Verify collection counts, indexes (including `uniq_address_create_request_per_owner`), aggregate IDs, request receipts, EventAudit/Outbox continuity, and Order snapshot immutability.
6. Run the Address domain, persistence, application, User/token, and Order integration suites against the restored environment.
7. Obtain explicit recovery approval before any production cutover. Never restore over the live database as an exploratory step.

### SLO and alert acceptance

Complete [the Address SLO and alert acceptance worksheet](./address-slo-acceptance-template.md) from representative production-like measurements. Do not convert the CI soak p95 or synthetic request rate into a production target. RPO must be measured with a durable marker that is checked after restore; RTO must include application and dependency verification, not just the MongoDB restore command. Numeric SLOs and alert thresholds remain pending until the service owner approves the measured baseline.

### Guarded operator drill

For a production-like rehearsal, use `scripts/address-production-restore-drill.mjs` from a trusted operator host with a matching `mongosh`, `mongodump`, and `mongorestore` toolchain. The script is deliberately opt-in and will refuse to run unless all of the following hold:

- `ADDRESS_RESTORE_APPROVAL=I_APPROVE_ISOLATED_RESTORE` and a change/approval reference are supplied.
- Both MongoDB URIs are full-deployment URIs with no database path; the source and recovery replica sets have different set names and disjoint members.
- Both clusters have a writable primary, use the same MongoDB server version, and the recovery cluster has no user databases or collections.
- Archive and receipt paths are absolute and do not already exist.
- The source contains the Address aggregate, shared Outbox, delivery-attempt and append-only Audit collections with their required unique indexes. The `mongodump` and `mongorestore` Database Tools versions must also match.

PowerShell example (use operator-managed secrets; never paste credentials into chat or incident tickets):

```powershell
$env:ADDRESS_BACKUP_SOURCE_URI = "mongodb://<backup-user>:<secret>@<source-members>/?replicaSet=<source-rs>&authSource=admin"
$env:ADDRESS_BACKUP_TARGET_URI = "mongodb://<restore-user>:<secret>@<isolated-members>/?replicaSet=<recovery-rs>&authSource=admin"
$env:ADDRESS_BACKUP_ARCHIVE = "D:\secure-backups\address-phase8\full.archive.gz"
$env:ADDRESS_BACKUP_RECEIPT = "D:\secure-backups\address-phase8\restore-receipt.json"
$env:ADDRESS_RESTORE_APPROVAL = "I_APPROVE_ISOLATED_RESTORE"
$env:ADDRESS_RESTORE_APPROVAL_REFERENCE = "CHG-12345"
node scripts/address-production-restore-drill.mjs
```

The script performs a full `mongodump --oplog`, restores with `mongorestore --oplogReplay`, never uses `--drop`, verifies recovery-cluster isolation and the required Address/EventAudit index sets, computes the archive SHA-256, and writes a permission-restricted receipt without MongoDB URIs or document data. On POSIX hosts the archive and receipt are restricted to owner-only permissions; on Windows, the operator must use an ACL-restricted, encrypted backup directory. It does not write to the source cluster, delete the archive, clean up the recovery cluster, or approve production cutover.

A successful receipt is intentionally marked `RESTORE_VERIFIED_PENDING_OPERATOR_SIGNOFF`. It records backup and restore-verification durations, but explicitly leaves RPO unmeasured and production cutover unapproved. The operator must still run the application suites against the restored cluster, verify historical Order snapshots, record the actual recovery point, and obtain owner sign-off. If a command fails after creating the archive or starting restore, preserve the evidence, investigate, and use a fresh isolated target and new paths for a subsequent drill.

## Rollback

Rollback is deployment/configuration rollback only. Do not reverse-mutate Address aggregates, User full names, token versions, EventAudit records, or historical Order snapshots to simulate rollback.

## CI load evidence and production SLOs

The mandatory Address HTTP E2E includes both an eight-request bounded concurrent create/retry scenario and a 60-second sustained eight-way create/retry soak. Both record p95/max latency and assert a generous CI guardrail (p95 under 5 seconds, max under 10 seconds) while proving unique aggregate IDs, exact durable aggregate counts, and stable same-key retries. The MongoDB fault drill also verifies that list, get, update, set-default, and delete return a sanitized 503 while the database is unavailable, then verifies the committed aggregate remains unchanged after recovery.

These CI guardrails are not production SLOs. Production latency/error-rate targets, longer soak duration, capacity limits, and alert thresholds must be set from measured deployment baselines before Phase 8 can be closed.

## Phase 8 exit gates

- Positive, negative, and indeterminate outcomes have deterministic tests and log policies.
- User profile/session/token failure matrix and real Redis tests pass.
- Address same-key retry, concurrent duplicate, and actual HTTP response-loss E2E pass.
- MongoDB backup/isolated restore drill passes and production restore procedure is rehearsed.
- Address-specific load/soak and dependency-chaos evidence is recorded.
- Operators can diagnose and recover through supported mechanisms without direct database edits.
- Retention, receipt cleanup, monitoring, alerts, and production SLOs are approved.
