# Address Legacy Migration — Phase 7.1 Inventory

**Status:** Phase 7.1 CLOSED — inventory accepted; no data or runtime behavior changed.  
**Inventory branch:** `feature/address-legacy-migration-inventory`  
**Inspected branch:** `feature/address-legacy-migration-inventory` (the inventory document and targeted source files were reviewed at this branch head).  
**Baseline:** PR #47 head `3dea8f5f0b562a693b8771f5079907639d0cb932`  
**Stack position:** PR #47, based on `feature/address-policy-driven-country-rules` (PR #45 remains an earlier open draft in the stack).

## 1. Migration decision already in force

The new Address aggregate is a replacement system, not a cosmetic v2 wrapper around the old entity. The inspected baseline currently has two separate persistence models:

- Legacy: MongoDB collection `addresses`, Mongoose `AddressSchema`, Mongo ObjectId identity.
- New: MongoDB collection `address_aggregates`, `AddressAggregatePersistenceSchema`, UUID `aggregateId`, explicit version, soft-delete timestamp, country-neutral location/details, buyer and recipient identity snapshots.

**Phase 7.1 identity decision (approved by the user):** Address will use BSON ObjectId as its canonical domain identity, encapsulated in an Address `AddressId` Value Object. The Domain may depend on the standalone `bson` package, as the existing `UserId` Value Object already does; it must not depend on Mongoose, MongoDB driver APIs, collections, or database-specific repositories. The VO owns validation, generation, equality, and canonical lowercase 24-hex serialization. Application/API contracts carry the canonical 24-hex string. Mongo persistence maps it to BSON ObjectId; a future SQL adapter stores the same canonical value in `CHAR(24)` (or equivalent), so changing persistence does not change the domain identity policy.

**Implementation gap found:** the current legacy `Address` entity directly constructs `ObjectId` and stores its ID as a string, but it has no `AddressId` Value Object. The replacement aggregate currently calls `randomUUID()` in the Domain, validates UUID syntax during restore, stores `aggregateId` as a string, and exposes UUID in its response. `CheckoutDto` uses `IsUUID('4')`, and `tests/order-address-aggregate.integration.test.mjs` explicitly asserts that UUID is accepted and a 24-hex Mongo ObjectId is rejected. Therefore the approved policy is not implemented yet; Phase 7.2 must include a deliberate ID-contract migration, not merely a persistence mapper change.

**Existing reusable precedent:** `src/Modules/User/Domain/ValueObjects/UserId.vo.ts` uses the standalone `bson` package (not Mongoose) and encapsulates generation, parsing, equality, and string conversion. Address should follow the same dependency boundary, while exposing an immutable `AddressId` rather than leaking `ObjectId` into consumers.

This decision means the current UUID-based aggregate identity is a transitional implementation to be replaced deliberately. Do not cast UUID strings to ObjectId or silently reinterpret IDs. Phase 7.2 must define an explicit, durable mapping for every existing UUID aggregate ID and every legacy ObjectId, including collision detection and preservation of historical Order `addressId` values. Where a legacy ObjectId can safely remain the canonical ID, preserve it; otherwise record the old-to-new mapping. Existing Order snapshots and historical references must remain readable and must not be rewritten merely to normalize IDs.

No legacy document has been migrated, rewritten, or deleted by the inspected changes. Keep this separation until a deliberate, verified cutover.

## 2. Confirmed legacy runtime surface

| Surface | Current implementation | Migration implication |
|---|---|---|
| HTTP controller | `src/Modules/Address/Application/Controllers/Address.controller.ts`, `@Controller('addresses')` | Legacy route remains live. |
| Legacy operations | `POST /addresses`, `GET /addresses`, `POST /addresses/:id/default`, `DELETE /addresses/:id` | Create/list/default/delete contract still exists; delete is hard delete. |
| Legacy application service | `src/Modules/Address/Application/Services/Address.service.ts` | Still implements old CRUD and old role check (`canPurchase()`). |
| Legacy repository port | `src/Modules/Address/Domain/Repositories/Address.repository.interface.ts` | ObjectId-era repository contract remains. |
| Legacy repository | `src/Modules/Address/Infrastructure/Repositories/Address.repository.impl.ts` | Reads/writes/deletes the old collection directly; no aggregate version or soft-delete semantics. |
| Legacy schema | `src/Modules/Address/Infrastructure/Schemas/Address.schema.ts` | Collection is explicitly `addresses`; province/city/street/postalCode/receiverName/receiverPhone/isDefault shape. |
| Module wiring | `src/Modules/Address/Address.module.ts` | Both old and new controllers, schemas, and providers are still registered. Legacy code is not yet retired. |

The old API does not expose a detail GET or update endpoint in the inspected controller. The new API is mounted separately at `/addresses/v2` and provides create, cursor-paginated list, default lookup, detail, optimistic-version update, default switch, and soft delete.

## 3. Confirmed new-system consumers

### Order / Checkout

The current inspected `OrderService.checkout` uses `AddressAggregateApplicationService.get(ownerUserId, addressId)`; it no longer injects `IAddressRepository` or reads the legacy Address entity. The current `CheckoutDto` validates an Address aggregate UUID (`IsUUID('4')`), not a Mongo ObjectId.

At checkout, Order copies the Address aggregate into `shippingAddress`, including country, administrative areas, address details, postal code, buyer and recipient identity, and compatibility display fields. The Order schema and mapper preserve the snapshot. The code comment and implementation explicitly state that Order must not resolve Address again after creation. The current checkout DTO accepts UUID v4; this must change to strict canonical 24-hex `AddressId` validation when the identity implementation is migrated. Historical Order `addressId` values remain opaque historical references and must not be force-converted.

**Historical Order rule:** do not rewrite historical `addressId` values or shipping snapshots as part of this migration. Existing Order documents may contain legacy ObjectId strings and older, smaller shipping snapshots. New orders use aggregate UUIDs and the full immutable snapshot. The `addressId` field is therefore a historical/reference field, not permission to load the live Address during order reads. The current Order integration test also explicitly locks in the temporary UUID-only contract; it must be revised when the canonical `AddressId` cutover is implemented, while separate historical-document compatibility tests preserve old ObjectId and UUID references as opaque strings.

### Cart

The inspected `CartService` has no Address repository/service dependency. Address selection occurs at checkout, not in Cart. Do not introduce Address persistence into Cart as part of the migration.

### User

The new Address application service uses `UserService.ensureAddressSenderProfile` for sender identity. The buyer/sender stored on an Address aggregate is an address-scoped snapshot; changing it must not be treated as an instruction to rewrite the canonical User full name when the account already has a real name. The existing sender-profile feature switch remains part of this contract.

## 4. Data-shape and semantic differences to resolve before migration

| Concern | Legacy `addresses` | New `address_aggregates` | Required treatment |
|---|---|---|---|
| Identity | BSON ObjectId | UUID `aggregateId` in the inspected baseline; target is domain `AddressId` backed by BSON ObjectId | Preserve legacy ObjectIds when safe; explicitly map existing UUID aggregate IDs to canonical ObjectIds; detect collisions; never rewrite historical Order IDs. |
| Owner | `userId` | `ownerUserId` | Preserve exact owner association and verify owner exists. |
| Label | `title` | `label` | Map with policy length/normalization validation. |
| Location | Plain `province`, `city` strings | `countryCode` plus structured province/city identifiers and names | Country must not be guessed. Province/city IDs must be resolved against the selected country policy/geography. |
| Details | `street` | `addressLine` and optional structured details | Mapping needs reviewed country-specific composition; do not silently drop street text. |
| Postal code | Required string in old schema/DTO | Policy-controlled optional/required value | Revalidate with the selected country policy; invalid records must be reported/quarantined, not coerced. |
| Sender/buyer | No independent sender snapshot field in old schema | Required buyer identity snapshot | Resolve from canonical User profile only when valid; missing/placeholder identity requires an explicit remediation path, not invented data. |
| Recipient | `receiverName`, `receiverPhone` | Recipient identity and `sameAsBuyer` | Map receiver fields, but do not infer `sameAsBuyer` merely because names/phones happen to match. |
| Default | Boolean | Boolean with unique active-default-per-owner index | Resolve duplicate legacy defaults deterministically and record every conflict before import. |
| Lifecycle | Hard delete | Versioned soft delete | Preserve legacy rows during migration; never translate a deleted/unknown state into an active address. |
| Concurrency | No expected version in legacy API | Optimistic version | New writes must use aggregate versioning after cutover. |

## 5. Confirmed compatibility boundary

- `/addresses` is still registered and serves the legacy model.
- `/addresses/v2` serves the new aggregate model.
- The response DTOs and identifier formats differ. This is a breaking contract change for clients that switch endpoints without adapting payloads and IDs.
- The module registers both Mongo schemas. The legacy provider is still constructed even though the current Order checkout has moved to the new application contract.
- PR #45 explicitly states that no migration, deletion, or rewriting of the legacy `addresses` collection was included and that the legacy endpoints remain during the compatibility period.

No endpoint redirect or implicit dual-write is present in the inspected code. Do not add dual-write until consistency, idempotency, failure handling, and source-of-truth ownership are designed and tested.

## 6. Inventory coverage and limits

The Git tree at the Phase 7.1 head was enumerated recursively (654 file blobs; tree response not truncated, 648 text/code/documentation candidates). Top-level structure contains the API (`src`, `tests`, `config`, `scripts`, `infra`, `docs`) and no in-repository `apps`, `frontend`, `mobile`, `clients`, or `sdk` tree. This establishes that client applications are not included in this repository snapshot; it does not establish whether deployed/external clients exist.

The inventory directly inspected the following branch-head surfaces:

- Address module composition, both controllers and services, both repository/schema paths, aggregate ports, Mongo unit-of-work, and legacy/new Domain entities/aggregate.
- Order checkout service, DTO, persistence schema, domain snapshot contract, mapper, and the explicit UUID-vs-ObjectId integration assertion.
- Cart application service and module wiring; no direct Address service/repository reference was found in the inspected Cart service.
- User service/module and existing `UserId` Value Object; sender-profile integration tests.
- All eight Address-specific test files, including EventAudit, policy, persistence, controller, application, User identity, and Order checkout integration tests.

**Additional persistence-abstraction finding:** `AddressUnitOfWorkPort` currently imports Mongoose `ClientSession` into the Application layer, and the Mongo repository uses that concrete session type. This is a persistence leak that must be removed behind a technology-neutral transaction context/port before claiming that an SQL adapter can replace Mongo without Application/Domain changes. It is an architecture item for Phase 7.2 design; no runtime refactor is included in this inventory.

The repository-wide GitHub code-search index available during this review resolves against the default branch, not the unmerged branch head. Exact-commit file reads and targeted inspection were used instead. The inspected direct runtime wiring confirms both controllers remain registered, Order is the new aggregate consumer, Cart has no direct Address dependency, and User is called for sender identity. This targeted review is not equivalent to a branch-wide `git grep`; the exact local command below remains the final exhaustive source-search evidence. Any consumers outside this repository must be inventoried separately.

## 7. Explicit non-goals for Phase 7.1

- No migration script or production data write.
- No dual-write, endpoint redirect, route removal, schema removal, or collection deletion.
- No Order historical data rewrite.
- No PCC integration.
- No test weakening or skipping.
- No fault-injection suite for User token issuance in this phase; the user explicitly deferred that failure-management work to Phase 8.

## 8. Operator confirmations and evidence boundaries

The project owner explicitly confirmed the following for this migration:

1. There is no meaningful real Address dataset that needs to be migrated. This is an operator statement, not a fabricated database count. No production/local collection count is claimed.
2. There are no deployed frontend/mobile/third-party clients, scheduled jobs, or external integrations that depend on the legacy `/addresses` API or directly consume the legacy `addresses` collection.
3. Therefore, the migration does not need a production-data bulk transfer or external-client compatibility window. Structural compatibility inside this repository is still required until the legacy implementation is retired.

The recursive repository tree and targeted source inspection established the known in-repository runtime surfaces described above. A local `git grep` output was not supplied, so this document does not claim a locally executed grep transcript. This limitation is recorded rather than represented as evidence that no references exist. The inspected module wiring, controllers, services, repositories, Order/Cart/User integrations, and Address-specific tests provide the reviewed inventory baseline.

The read-only MongoDB anomaly query is not required as a blocker for 7.1 because the owner confirmed there is no meaningful dataset to migrate. If any records are later discovered in `addresses` or `address_aggregates`, Phase 7.2 must stop before mutation and run a fresh count/reconciliation baseline. No data will be silently discarded or assumed absent by migration code.

## 9. Phase 7.1 closure

**Phase 7.1 status: COMPLETE.** The following are now established:

- Legacy and replacement Address runtime surfaces, route contracts, schemas, repositories, and first-party consumers have been inventoried.
- The owner confirms there are no external clients or jobs depending on the old API/collection.
- The owner confirms there is no meaningful real dataset requiring bulk migration.
- Historical Order references and immutable shipping snapshots must remain untouched.
- Canonical identity is approved as a BSON ObjectId-backed Domain `AddressId` Value Object, with standalone `bson` as the only allowed BSON dependency in Domain.
- The current UUID aggregate identity is transitional and must be replaced with an explicit mapping strategy, not string casting.
- The Application layer's Mongoose `ClientSession` leak is an explicit 7.2 refactoring item.
- No migration writes, legacy deletion, dual-write, endpoint redirect, or historical Order rewrite occurred in 7.1.
- Token-issuance failure-injection tests remain deferred to Phase 8.

The lack of a local grep transcript is a recorded evidence limitation, not a claim that the command was executed. Before retiring legacy code, the implementation must include a final repository-wide reference scan and CI verification.

**Next phase:** Phase 7.2 — implement the canonical AddressId contract and a non-destructive, idempotent, resumable identity/reconciliation foundation. Preserve legacy ObjectIds where safe, explicitly map transitional UUIDs, isolate transaction contexts from Mongoose in Application, and retain all historical Order references/snapshots unchanged.


Phase 7.1 is complete only when all of the following are evidenced:

1. Branch-local search has enumerated every in-repository import/reference to legacy `AddressService`, `IAddressRepository`, `AddressSchema`, old collection name, and `/addresses` route.
2. Every consumer is classified as migrated, compatibility-only, external/unknown, or safe to retire—with the exact owning module/package and contract.
3. Legacy and new API payloads, ID formats, auth/ownership rules, role behavior, default semantics, and deletion semantics are compared.
4. Legacy data anomalies are quantified: missing User, missing/blank phone and receiver name, missing/blank postal code, duplicate defaults, and missing canonical sender name. Country and province/city cannot be declared unknown/valid from the legacy schema because it stores no country or structured geography; phone/postal format validation must not assume a country.
5. The import mapping and unresolved-record policy are approved before any migration code is written.
6. Historical Order invariants and rollback boundaries are explicitly tested in the later migration phase.

**Phase 7.1 status:** the in-repository architectural baseline, old/new API surfaces, known first-party consumers, identity incompatibility, and canonical `AddressId` decision are documented at the exact branch head. The targeted source inspection is complete. Formal closure is still blocked on three evidence items that cannot be obtained from the GitHub repository snapshot: (1) output of the exhaustive local `git grep` at the recorded commit, (2) confirmation from the operator whether any deployed/external client or job calls the legacy route/collection, and (3) the read-only local MongoDB anomaly report. Do not represent these as zero or complete by assumption. Once those three results are reviewed, update this document with the evidence and close 7.1; do not begin migration writes before that.

**Next phase after closure:** 7.2 — design the non-destructive, idempotent, resumable migration and reconciliation plan. The design must include legacy ObjectId and transitional UUID mapping into canonical AddressId, without rewriting historical Order references.
