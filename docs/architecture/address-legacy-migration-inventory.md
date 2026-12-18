# Address Legacy Migration — Phase 7.1 Inventory

**Status:** Inventory baseline only; no data or runtime behavior changed.  
**Inspected branch:** `feature/address-user-identity-hardening`  
**Inspected head:** `3dea8f5f0b562a693b8771f5079907639d0cb932`  
**Stack position:** PR #47, based on `feature/address-policy-driven-country-rules` (PR #45 remains an earlier open draft in the stack).

## 1. Migration decision already in force

The new Address aggregate is a replacement system, not a cosmetic v2 wrapper around the old entity. The two persistence models are currently separate:

- Legacy: MongoDB collection `addresses`, Mongoose `AddressSchema`, Mongo ObjectId identity.
- New: MongoDB collection `address_aggregates`, `AddressAggregatePersistenceSchema`, UUID aggregate identity, explicit version, soft-delete timestamp, country-neutral location/details, buyer and recipient identity snapshots.

No legacy document has been migrated, rewritten, or deleted by the inspected changes. Keep this separation until a deliberate, verified cutover. Do not silently reinterpret legacy ObjectIds as aggregate UUIDs.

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

At checkout, Order copies the Address aggregate into `shippingAddress`, including country, administrative areas, address details, postal code, buyer and recipient identity, and compatibility display fields. The Order schema and mapper preserve the snapshot. The code comment and implementation explicitly state that Order must not resolve Address again after creation.

**Historical Order rule:** do not rewrite historical `addressId` values or shipping snapshots as part of this migration. Existing Order documents may contain legacy ObjectId strings and older, smaller shipping snapshots. New orders use aggregate UUIDs and the full immutable snapshot. The `addressId` field is therefore a historical/reference field, not permission to load the live Address during order reads.

### Cart

The inspected `CartService` has no Address repository/service dependency. Address selection occurs at checkout, not in Cart. Do not introduce Address persistence into Cart as part of the migration.

### User

The new Address application service uses `UserService.ensureAddressSenderProfile` for sender identity. The buyer/sender stored on an Address aggregate is an address-scoped snapshot; changing it must not be treated as an instruction to rewrite the canonical User full name when the account already has a real name. The existing sender-profile feature switch remains part of this contract.

## 4. Data-shape and semantic differences to resolve before migration

| Concern | Legacy `addresses` | New `address_aggregates` | Required treatment |
|---|---|---|---|
| Identity | Mongo ObjectId | UUID `aggregateId` | Create and persist an explicit old-ID → new-ID mapping; never derive UUID from ObjectId or overwrite historical Order IDs. |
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

The inventory directly inspected the current PR #47 head for:

- Address module composition, both controllers and services, both repository/schema paths, aggregate ports and Mongo unit-of-work.
- Order checkout service, DTO, controller, persistence schema, domain snapshot contract, and mapper.
- Cart application service.
- Address aggregate integration and persistence tests.

The repository-wide GitHub code-search index available during this review resolves against the default branch, not the unmerged PR #47 head. It is therefore not treated as proof that no additional consumers exist. Before deleting or unmounting legacy code, Phase 7.1 still requires a branch-local full-text search (including frontend/client packages, scripts, test fixtures, imports, DI tokens, collection names, and API route strings) and a review of deployment/external-client usage. Any consumers outside this repository must be inventoried separately.

## 7. Explicit non-goals for Phase 7.1

- No migration script or production data write.
- No dual-write, endpoint redirect, route removal, schema removal, or collection deletion.
- No Order historical data rewrite.
- No PCC integration.
- No test weakening or skipping.
- No fault-injection suite for User token issuance in this phase; the user explicitly deferred that failure-management work to Phase 8.

## 8. Phase 7.1 exit criteria

Phase 7.1 is complete only when all of the following are evidenced:

1. Branch-local search has enumerated every in-repository import/reference to legacy `AddressService`, `IAddressRepository`, `AddressSchema`, old collection name, and `/addresses` route.
2. Every consumer is classified as migrated, compatibility-only, external/unknown, or safe to retire—with the exact owning module/package and contract.
3. Legacy and new API payloads, ID formats, auth/ownership rules, role behavior, default semantics, and deletion semantics are compared.
4. Legacy data anomalies are quantified: missing User, malformed phone/postal code, unknown country/area, duplicate defaults, incomplete receiver data, and missing canonical sender name.
5. The import mapping and unresolved-record policy are approved before any migration code is written.
6. Historical Order invariants and rollback boundaries are explicitly tested in the later migration phase.

**Next phase after this inventory:** 7.2 — design the non-destructive, idempotent, resumable migration and reconciliation plan. Implementation must wait until the full branch-local/external consumer inventory and data anomaly report are available.
