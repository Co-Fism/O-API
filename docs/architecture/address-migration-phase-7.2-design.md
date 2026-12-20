# Address Migration — Phase 7.2 Canonical Identity and Recoverable Migration Design

**Status:** Design baseline approved for implementation; no collection rewrite or migration run is authorized in this phase.
**Branch:** `feature/address-canonical-id-migration-v2`
**Parent:** Phase 7.1 inventory branch.
**Canonical ID:** BSON ObjectId, represented outside the Mongo adapter as lowercase 24-character hexadecimal text.

## 1. Phase 7.2 objectives

1. Replace UUID v4 aggregate identity with a Domain `AddressId` Value Object backed only by the standalone `bson` package.
2. Keep MongoDB/Mongoose types out of Domain and Application contracts. Mongo persistence maps canonical 24-hex IDs to BSON ObjectId.
3. Make the Address Application transaction boundary technology-neutral; Mongoose `ClientSession` is resolved only inside Infrastructure adapters.
4. Update checkout and all new Address API contracts to validate canonical AddressId values.
5. Define durable, collision-safe, resumable identity reconciliation for both legacy `addresses` ObjectIds and transitional UUIDs in `address_aggregates`.
6. Preserve every historical Order `addressId` and immutable `shippingAddress` snapshot byte-for-byte; Orders never resolve live Address records.
7. Keep legacy routes, collection, and providers intact until a later controlled cutover.

## 2. Canonical AddressId contract

- `AddressId.generate()` creates a BSON ObjectId.
- `AddressId.createFromPlain(value)` accepts only exactly 24 hexadecimal characters; no UUID, ObjectId object, coercion, trimming, or alternate representation is accepted at API/application boundaries.
- Serialization is canonical lowercase via `toString()`.
- Equality is value-based.
- Domain imports `ObjectId` from `bson` only. It must not import Mongoose or MongoDB driver APIs.
- The aggregate stores an AddressId internally. Persistence, DTO, cursor, event and Order contracts serialize it as a 24-hex string.
- Address domain event schema v1 remains registered for historical UUID-based Outbox envelopes; new events use schema v2 with canonical 24-hex AddressId. Never reinterpret old event IDs or mutate historical envelopes.
- Mongo schema uses BSON ObjectId for `aggregateId`; mapper is the only layer converting between AddressId and BSON persistence values.

## 3. Transitional UUID reconciliation

The old aggregate implementation used UUID v4 strings. UUIDs are not converted by truncation, hashing, parsing as ObjectId, or deterministic substring tricks.

The later migration runner (Phase 7.3) will maintain a durable identity ledger in a dedicated collection, with at minimum:

| Field | Purpose |
|---|---|
| `sourceKind` | `LEGACY_OBJECT_ID` or `TRANSITIONAL_UUID` |
| `sourceId` | Exact original source identifier, preserved verbatim |
| `targetAddressId` | Canonical BSON ObjectId |
| `ownerUserId` | Ownership evidence used during reconciliation |
| `sourceCollection` | Exact source collection |
| `sourceFingerprint` | Stable hash of migration-relevant source fields |
| `status` | `PLANNED`, `APPLIED`, `VERIFIED`, or `QUARANTINED` |
| `migrationVersion` | Version of the mapping rules |
| `createdAt`, `updatedAt` | Audit timestamps |

Required unique constraints:
- `(sourceKind, sourceId)` unique — retrying a source record returns the same target.
- `targetAddressId` unique — two sources can never silently claim one canonical ID.
- Optional owner/source indexes support reconciliation and operator review.

Mapping rules:
1. A legacy `addresses._id` already is a BSON ObjectId and should remain the canonical AddressId where the new aggregate can safely represent that record.
2. A transitional UUID aggregate receives a newly generated ObjectId exactly once; the ledger stores the UUID → ObjectId mapping before any target write.
3. Repeated execution must reuse the ledger mapping and must never generate a second target ID for the same source.
4. A target collision, duplicate source, owner mismatch, malformed UUID, unknown source kind, or fingerprint drift is a conflict requiring quarantine/operator resolution—not overwrite.
5. A source row is not deleted during copy/reconciliation. Legacy retirement is a separate later cutover.
6. Because the owner reports no meaningful real dataset, the initial migration run is expected to be a no-op after it verifies source counts. The runner must still be safe if records are discovered later.

## 4. Data migration and conflict policy

The mapping ledger is not permission to guess business data. The following remain mandatory before copying a source row:

- Preserve exact owner identity.
- Do not infer country from province/city strings.
- Do not invent province/city identifiers.
- Revalidate postal code and phone only against an explicitly resolved country policy.
- Resolve sender identity from the canonical User only when it is a real, valid profile; never invent a name.
- Preserve recipient fields. Do not infer `sameAsBuyer` from coincidentally equal names or phone numbers.
- Duplicate default addresses must be reconciled deterministically with a conflict record; never silently choose one.
- Unsupported or ambiguous rows are quarantined with a reason and source reference, not coerced or discarded.

## 5. Historical Order invariants

- No migration step updates historical Order documents.
- Historical `addressId` values (legacy ObjectId strings or transitional UUID strings) remain opaque historical references.
- Existing `shippingAddress` snapshots remain unchanged.
- Order read, update, payment and fulfillment paths must not resolve the current Address aggregate using historical `addressId`.
- Only new checkout requests validate canonical 24-hex AddressId and resolve the current owned Address aggregate before creating the immutable snapshot.
- Tests must prove that a historical Order with UUID or legacy ObjectId reference can still be hydrated/read without an Address lookup.

## 6. Transaction boundary

Application ports use an opaque `AddressTransactionContext`, not `mongoose.ClientSession`. The Mongo UoW creates the context and registers its active session in an Infrastructure-only registry. The Mongo Address repository and EventAudit adapter resolve that context to the same active session. The context is valid only inside the UoW callback and must fail closed if used outside it.

The Address module's Application layer must not import Mongoose types. Mongo-specific session handling remains in:
- `MongoAddressUnitOfWork`
- `AddressAggregateMongoRepository`
- `AddressEventAuditAdapter`
- the shared EventAudit persistence adapter boundary

The transaction still atomically covers aggregate writes, Outbox append and COMMITTED Audit append. No network publication is permitted inside the transaction callback.

## 7. Rollout and rollback boundaries

Phase 7.2 establishes identity contracts and transaction abstraction only. The Mongo repository now performs a read-only startup preflight and refuses to serve `address_aggregates` while non-ObjectId or missing aggregate IDs remain; it never rewrites them. Therefore this branch must not be deployed against a populated transitional collection until Phase 7.3 has completed its dry-run/reconciliation and any required migration. It does not:
- run a data migration,
- rewrite either Address collection,
- rewrite Orders,
- remove `/addresses`,
- remove the legacy schema/provider,
- dual-write,
- redirect endpoints,
- or merge stacked PRs out of order.

Phase 7.3 will implement a dry-run-first, idempotent, resumable migration runner and verify the ledger/source/target invariants. Phase 7.4 will own controlled cutover and legacy retirement.

## 8. Required verification

- AddressId accepts valid 24-hex input, canonicalizes uppercase input to lowercase, generates valid IDs, compares by value, and rejects UUIDs/malformed strings.
- Domain tests prove Address aggregate create/restore and event identity use canonical AddressId.
- Mongo mapper tests prove ObjectId ↔ canonical string round trips and reject malformed stored IDs.
- Checkout DTO accepts canonical AddressId and rejects UUID.
- Historical Order compatibility tests preserve UUID/ObjectId address references and snapshots without live Address lookups.
- Application ports contain no Mongoose imports; transaction context cannot be used outside its owning transaction.
- EventAudit remains in the same transaction and retains PII-free metadata.
- Full existing CI stays enabled; no tests are skipped, weakened, or suppressed.
- Token issuance failure-injection tests remain deferred to Phase 8.
