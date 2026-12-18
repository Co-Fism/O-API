# Address Domain Foundation

## Boundary

The Address domain is an independent business capability. It MUST NOT import or depend on Platform Control Center (PCC), NestJS, HTTP DTOs, Mongoose, Redis, or infrastructure adapters.

Address owns saved delivery-location data and recipient details. It does not own account identity, authorization roles, buyer lifecycle, order state, shipping-provider execution, or platform governance.

- The User/Identity capability remains authoritative for the account holder's canonical identity.
- Address stores a buyer identity snapshot for the address-book context; it is distinct from the recipient snapshot.
- The recipient may be another person. The `RecipientIdentity.sameAsBuyer` factory is the only way to mark recipient as buyer, ensuring copied name and phone values are identical at construction time.
- Order/Checkout must create its own immutable buyer and recipient snapshots at order placement. It must not depend on a mutable saved Address record for historical order data.

## Domain model

- `AddressId` is the canonical aggregate identity: standalone `bson` ObjectId internally, serialized as lowercase 24-hex text. Domain does not depend on Mongoose or MongoDB driver APIs.\n- `AddressAggregate` owns the saved destination, owner reference, buyer/recipient snapshots, default state, soft-delete state, timestamps, and aggregate version.
- Updates are no-op aware, validate cross-field country/postal-code consistency before mutation, and preserve optional postal-code clearing through an explicit `null`.
- Reconstitution through `restore` does not replay creation events.
- Domain events are versioned metadata facts: `Address.Created`, `Address.Updated`, `Address.DefaultChanged`, and `Address.Deleted`.
- Event payloads contain aggregate metadata and allowlisted change names only. Names, phone numbers, postal codes, and address text are deliberately excluded.

## EventAudit integration boundary

`AddressEventAuditPort` is the application-facing contract. `AddressEventAuditAdapter` maps Address domain events to versioned shared `DomainEventEnvelope` records and append-only `AuditRecord` facts through `TransactionalEventAuditAppender`.

The Application port accepts only an opaque `AddressTransactionContext`. The Mongo EventAudit adapter resolves that context to the active native session inside Infrastructure. The shared appender writes each event to the shared Outbox and its matching COMMITTED Audit fact using the same session as the aggregate repository. If either append fails, the caller must abort the business transaction. The caller must clear aggregate events only after the encompassing transaction commits; it must not clear events after an aborted or failed transaction.

The adapter retains strict version-1 schemas for historical UUID-based Outbox envelopes and registers version-2 schemas for new canonical AddressId events. Existing envelopes are never rewritten. Its audit details contain only aggregate ID, aggregate version, and domain-event ID. No raw address or contact data is sent to EventAudit.

The adapter is a composition boundary, not a dependency of the Address domain. The new aggregate-backed `/addresses/v2` command routes call it inside the same MongoDB transaction as aggregate persistence. The legacy `/addresses` routes remain on their legacy entity/repository during the compatibility period and do not claim transactional EventAudit coverage.

## Modularity and extension points

Country-neutral concepts are represented by value objects:
- `CountryCode`: ISO alpha-2 syntax.
- `AddressLocation`: province/city and optional district/region, with stable catalog IDs separate from display names.
- `AddressDetails`: address line and optional street/alley/plaque/unit/building/delivery instructions.
- `CountryPostalCode`: country-associated normalization and conservative syntax only; country-specific postal requirements are enforced by policies.
- `BuyerIdentity` and `RecipientIdentity`: independent contact snapshots.
- `AddressValidationPolicy`: versioned country/market-specific validation extension contract.
- `AddressCountryPolicyRegistry`: explicit policy activation and monotonically increasing policy versions. Iran is enabled by default; other countries are rejected until an explicit policy is registered.
- `IranAddressValidationPolicy`: normalizes Iranian national mobile numbers (including Persian/Arabic digits) to E.164 and enforces exactly 10 ASCII digits when an Iranian postal code is supplied.
- `InternationalAddressValidationPolicy`: requires E.164 contact phones and provides a conservative structural baseline for one explicitly enabled country; a country may replace it with a stricter policy.

Country-specific rules and geography catalogs must be added as adapters/policies. Do not embed Iran-only assumptions in shared value objects, and do not claim the generic postal-code syntax is a complete validator for every country.

Future address capabilities (for example delivery zones, geocoding, address verification, serviceability, address labels, or policy-driven restrictions) should be separate domain services/policies behind explicit contracts. They must not be added as PCC dependencies. A future PCC integration, if needed, belongs in an outer composition/administration adapter and must not become a dependency of the Address domain.

## Stage boundary

Stage A added the core aggregate and transactional EventAudit adapter. Stage B adds a separate persistence model, application commands/queries, and a versioned HTTP API. The legacy `addresses` collection and its controller/service remain available and unchanged during this compatibility period. No migration or destructive schema change is part of this stage.

The Address domain tests run through CI:
`pnpm run test:address-domain`.


## Stage B — transactional persistence foundation

Stage B starts the application-integration cutover without replacing the legacy HTTP flow yet.

- The new aggregate is persisted in the separate `address_aggregates` collection. The legacy `addresses` collection, its ObjectId identifiers, and its documents are not migrated, rewritten, or deleted.
- `AddressAggregateRepositoryPort`, `AddressUnitOfWorkPort`, and `AddressEventAuditPort` are application-facing boundaries and use an opaque `AddressTransactionContext`; none imports Mongoose. MongoDB implementations are infrastructure adapters.
- Repository writes require an active transaction and use optimistic aggregate-version matching. Pending domain events remain on the aggregate until the application transaction has committed successfully.
- The collection stores `aggregateId` as BSON ObjectId, enforces unique aggregate identity, and allows at most one non-deleted default address per owner. The mapper alone converts between BSON and the canonical 24-hex Domain/API representation. A default switch must unmark the prior default and mark the new one inside the same transaction.
- Buyer and recipient snapshots are independently persisted and reconstructed. The recipient-is-buyer flag is restored through `RecipientIdentity.sameAsBuyer`, not by trusting two potentially divergent copies.
- The Mongo unit of work uses snapshot reads, primary routing, and majority write concern. Its callback may be retried by the MongoDB driver and therefore must contain only transactional reads and writes.
- Integration tests run against a dedicated database whose name explicitly contains `test`; they cover round-trip mapping, transaction rollback, optimistic concurrency, default uniqueness/switching, soft deletion, and preservation of pending events.

This is the persistence foundation only. The legacy controller/service still uses the legacy entity and currently retains its previous customer-role check. Do not claim that the public Address API has been cut over, that legacy records are visible through the new aggregate repository, or that legacy endpoint writes are covered by the new EventAudit adapter. The next integration increment must add transactional application commands, connect the adapter to the real shared EventAudit composition, and only then plan a compatibility-safe API cutover. No destructive migration is part of Stage B.


## Stage B — aggregate-backed API and failure semantics

### HTTP routes

All routes below require a valid JWT. They operate only on the authenticated account's aggregate records; the owner ID is never accepted from the request body.

| Method | Route | Purpose |
|---|---|---|
| POST | `/addresses/v2` | Create an address |
| GET | `/addresses/v2` | Cursor-paginated list of active addresses |
| GET | `/addresses/v2/default` | Read the current default address |
| GET | `/addresses/v2/:id` | Read one owned active address |
| PATCH | `/addresses/v2/:id` | Partially update supported address fields |
| POST | `/addresses/v2/:id/default` | Set an address as default |
| DELETE | `/addresses/v2/:id?expectedVersion=N` | Soft-delete an address |

The legacy `/addresses` endpoints are intentionally not silently redirected to the new aggregate collection. This avoids hiding or orphaning existing ObjectId-based records before a separately reviewed compatibility/migration plan.

### Request contract

Create requires:
- `label`
- `location`: ISO alpha-2 `countryCode`, `province`, `city`, optional `district`/`region`
- `details`: `addressLine` and optional structured street/alley/plaque/unit/building/delivery instructions
- `recipient`: `{ "sameAsBuyer": true }` or `{ "sameAsBuyer": false, "fullName": "...", "phone": "+..." }`
- optional `postalCode` and `isDefault`

The buyer snapshot is read from the canonical User account. The caller cannot supply or override it. Address creation does not require the account to have the CUSTOMER role; it requires an existing account with a usable phone snapshot. This keeps address-book setup independent from the later USER-to-CUSTOMER purchase transition.

Update accepts any subset of `label`, `location`, `details`, `postalCode`, and `recipient`, plus a required positive `expectedVersion`. Send `postalCode: null` to clear it. A changed location must remain consistent with any retained postal code; clients changing countries should supply a matching postal code or explicitly clear it. Buyer identity is refreshed from User when an address is edited; a recipient marked `sameAsBuyer` is refreshed with it.

Set-default accepts `{ "expectedVersion": N }`. Delete requires `expectedVersion` as a query parameter. Read and mutation responses expose an `ETag` containing the aggregate version; the version is also present in the response body.

List accepts `limit` (1–100, default 25) and an opaque `cursor`. Pagination is stable on `createdAt` plus canonical 24-hex AddressId and remains owner-scoped.

### Transaction and failure guarantees

- Every mutation saves the aggregate, any previous/new default aggregate, and all corresponding Outbox + COMMITTED Audit records inside one Mongo transaction and one session.
- Aggregate events are cleared only after `withTransaction` reports a successful commit. A failed append or commit leaves the business state unchanged.
- Mongo transaction callback retries do not publish network events. The operation/correlation identifiers are created once at the HTTP boundary and reused for the command's event/audit append.
- Optimistic version checks reject stale client updates with HTTP 409. Concurrent default changes are serialized by Mongo transaction conflicts and protected by the unique active-default index.
- Deleting the current default promotes the newest remaining active address in the same transaction. Deleting the last address leaves no default.
- Cross-account reads and writes return 404, so the API does not reveal whether another account owns a given ID.
- Invalid DTO/domain values return 400; missing account/address returns 404; an account without a usable phone snapshot returns 422; stale versions/default uniqueness return 409.
- If the Shared EventAudit composition is unavailable, aggregate mutation commands fail closed with 503 before commit. No business write is allowed to bypass Audit.

### Shared EventAudit composition

For local development, set a dedicated stable 32-byte key as 64 hex characters in `SHARED_AUDIT_HMAC_KEY` (generate with `openssl rand -hex 32`). This key must be separate from JWT and Seller Application keys and must remain stable across restarts. The local composition is forbidden in production.

For production, enable the existing AWS/KMS/S3 Shared EventAudit composition. Do not use the local HMAC composition as production key custody. If neither composition is configured, the new aggregate API intentionally returns 503 for commands that require an Audit append.

### Verification

The CI suites include:
- `pnpm run test:address-domain`
- `pnpm run test:address-persistence`
- `pnpm run test:address-application`

The persistence/application integration suites require a dedicated Mongo replica-set database whose name contains `test`. They cover transaction rollback, audit append failure, ownership isolation, cursor pagination, no-CUSTOMER address creation, update/no-op/version conflict, default switching, default promotion on delete, duplicate concurrent commands, and country/postal validation.

No destructive migration is included. The new collection is `address_aggregates`; legacy `addresses` records are not rewritten or deleted.


## Stage C — Iran-first country policy foundation

- When `countryCode` is omitted, the application resolves it from the policy registry; the default is `IR`. The default can be changed only to a country with an enabled policy. Clients may explicitly select another country only when that country has an enabled policy.
- Iran is the only country enabled by the default registry. Iranian postal codes remain optional, but when supplied they must contain exactly 10 digits after Persian/Arabic digit normalization.
- The generic `CountryPostalCode` value object no longer embeds Iran-only rules. It performs country-neutral normalization/syntax checks; the resolved country policy owns semantic validation.
- International policies are explicit and versioned. PCC can supply serializable country policy settings for postal-code required/optional state, digits/alphanumeric format, length bounds, required administrative areas, and required address details. Replacing an active policy requires a strictly higher version; the default country can be changed only after that country is enabled.
- Unsupported/unconfigured country codes fail closed before persistence. There is no silent fallback to a permissive generic country policy.
- The Address module exports its policy registry as a composition contract. PCC must own authentication, authorization, approval, durable policy configuration, and audit of owner changes; it may call the registry only after those checks. Address does not import PCC and does not trust a client-supplied policy.
- This increment establishes the domain/application policy boundary and Iran default. Durable PCC policy administration and its approval/audit workflow remain an outer integration increment; an in-memory registry update alone must not be presented as a persisted owner configuration.
