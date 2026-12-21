# Address Migration — Phase 7.3 Identity Reconciliation

**Status:** Implementation in progress; the migration command has not been run with `--apply`.  
**Branch:** `feature/address-migration-reconciliation-v3`  
**Parent:** `feature/address-canonical-id-migration-v2`  
**Canonical identity:** BSON ObjectId, serialized outside Mongo persistence as lowercase 24-hex text.

## 1. Phase 7.3 boundary

Phase 7.3 implements a dry-run-first, idempotent and resumable identity reconciliation mechanism. It does not authorize production cutover or legacy deletion.

The migration runner has two modes:

- Default / `--dry-run`: read-only inventory and reconciliation report. It must not create collections or indexes, insert ledger rows, update Address documents, or change Orders. The report includes a SHA-256 `planFingerprint` over all selected source documents and existing ledger decisions.
- Explicit `--apply`: requires the exact `planFingerprint` from the reviewed dry-run. The runner recomputes it before any write and aborts if the source set, source content, or ledger mapping changed. It then creates the identity ledger and its verified indexes, records mapping/quarantine decisions, and performs only the approved transitional UUID-to-ObjectId identity update inside a Mongo transaction.

The command requires `MONGO_URI`. Apply mode also requires a replica set or sharded cluster. No CLI migration was executed with `--apply` against a developer, staging or production database. Apply-mode behavior is exercised only against isolated integration-test databases.

## 2. Durable identity ledger

Collection: `address_identity_migration_ledger`.

Each record contains:

- `sourceKind`: `LEGACY_OBJECT_ID` or `TRANSITIONAL_UUID`.
- `sourceId`: the exact original source identifier.
- `targetAddressId`: canonical 24-hex ID when safely known; null when quarantined without a usable target.
- `ownerUserId`: owner evidence copied from the source record.
- `sourceCollection`: original collection.
- `sourceFingerprint`: SHA-256 over a stable, key-sorted serialization of the complete source document.
- `status`: `PLANNED`, `APPLIED`, `VERIFIED`, or `QUARANTINED`.
- `migrationVersion`, timestamps, and a machine-readable quarantine reason where needed.

Indexes enforce unique `(sourceKind, sourceId)`, unique non-null `targetAddressId`, and status/update-time lookup. Apply also verifies or creates the Address aggregate's existing `uniq_address_aggregate_id` unique index before touching aggregate records. An incompatible pre-existing index is a hard failure; the runner never drops or replaces indexes.

## 3. Transitional UUID aggregate records

For each valid UUID-v4 `address_aggregates.aggregateId`:

1. Recompute the complete source fingerprint and require a valid owner ID.
2. Reuse an existing mapping if one exists. Never allocate a second target ID for the same source.
3. If no mapping exists, allocate a BSON ObjectId and insert the mapping in the same transaction as the aggregate identity update.
4. Detect an existing aggregate or ledger mapping that already owns the target ID; quarantine instead of overwriting.
5. Update only `aggregateId` and add a `migrationIdentity` provenance envelope to the same aggregate document. All address fields, owner, version, timestamps, lifecycle state and recipient/buyer snapshots remain unchanged.
6. Verify the persisted ObjectId, owner, source UUID and source fingerprint, then mark the ledger `VERIFIED` in the same transaction.

The original UUID is preserved in both the ledger and `migrationIdentity.sourceId`. A changed source fingerprint, missing owner, malformed identity, owner mismatch, or target collision stops automatic migration and quarantines the record. A quarantined mapping is not silently retried or rewritten by a later run.

## 4. Legacy `addresses` records

Legacy ObjectIds are already canonical-format IDs and are recorded as their own proposed target IDs. They are **not copied into `address_aggregates`** by this runner.

The legacy schema does not establish a reliable country code, policy-resolved province/city identifiers, or a complete buyer/sender snapshot. Guessing those values would create invalid addresses and corrupt business identity. Therefore each legacy row is recorded as `QUARANTINED` with `LEGACY_ADDRESS_REQUIRES_EXPLICIT_COUNTRY_AND_SENDER_MAPPING`. Any ID collision with a current aggregate or another ledger mapping is also quarantined.

This preserves the full source row and provides an auditable reconciliation inventory. A separate reviewed business-data mapping is required before any legacy row can become a new aggregate. No legacy row is deleted or modified.

## 5. Historical Orders

The runner never opens the `orders` collection for writes. Historical `addressId` values and `shippingAddress` snapshots remain byte-for-byte unchanged, including references that still contain transitional UUIDs or legacy ObjectId strings.

The integration suite verifies this invariant before and after applying a transitional UUID identity mapping. Historical Orders must not resolve their old address references to the current live aggregate.

## 6. Runbook

Read-only preview (default behavior):

```powershell
$env:MONGO_URI = "mongodb://127.0.0.1:27018/shop_db?directConnection=true"
pnpm run migrate:address-identities -- --dry-run
```

Optional bounded inspection (read-only only; a limited plan cannot be applied):

```powershell
pnpm run migrate:address-identities -- --dry-run --limit=100
```

After reviewing the complete, unbounded dry-run report, copy its 64-character `planFingerprint` and pass it to apply:

```powershell
$planFingerprint = "<64-character planFingerprint from the reviewed dry-run>"
pnpm run migrate:address-identities -- --apply "--expected-plan-sha256=$planFingerprint"
```

Apply refuses to run without this reviewed fingerprint and does not support partial limits. The runner exits non-zero on execution errors and returns a distinct conflict exit code when reconciliation conflicts or malformed aggregate identities are found. Review the ledger and source/target counts before any subsequent rollout.

## 7. Verification and explicit non-goals

The integration suite covers:

- stable source fingerprinting and strict source classification;
- dry-run read-only behavior, including no ledger collection creation;
- transactional UUID identity mapping and durable ledger verification;
- idempotent re-execution without allocating a second ID;
- legacy row quarantine without source mutation;
- source fingerprint drift quarantine;
- target ID collision quarantine;
- malformed identity quarantine;
- historical Order reference and shipping snapshot preservation.

This phase does not:

- run the migration against a developer, staging, or production database;
- copy legacy address business fields into new aggregates;
- change historical Orders;
- delete or rewrite the legacy `addresses` collection;
- remove legacy routes, schemas or providers;
- dual-write or redirect APIs;
- perform application cutover;
- add PCC dependency;
- weaken or skip tests.

Token issuance failure-injection remains deferred to Phase 8, as previously directed.

**Phase 7.3 remains open** until the full CI matrix and the new Mongo integration suite pass, the dry-run output is reviewed, and any discovered records/conflicts receive an explicit reconciliation decision.
