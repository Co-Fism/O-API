# Address Domain Foundation

## Boundary

The Address domain is an independent business capability. It MUST NOT import or depend on Platform Control Center (PCC), NestJS, HTTP DTOs, Mongoose, Redis, or infrastructure adapters.

Address owns saved delivery-location data and recipient details. It does not own account identity, authorization roles, buyer lifecycle, order state, shipping-provider execution, or platform governance.

- The User/Identity capability remains authoritative for the account holder's canonical identity.
- Address stores a buyer identity snapshot for the address-book context; it is distinct from the recipient snapshot.
- The recipient may be another person. The `RecipientIdentity.sameAsBuyer` factory is the only way to mark recipient as buyer, ensuring copied name and phone values are identical at construction time.
- Order/Checkout must create its own immutable buyer and recipient snapshots at order placement. It must not depend on a mutable saved Address record for historical order data.

## Domain model

- `AddressAggregate` owns the saved destination, owner reference, buyer/recipient snapshots, default state, soft-delete state, timestamps, and aggregate version.
- Updates are no-op aware, validate cross-field country/postal-code consistency before mutation, and preserve optional postal-code clearing through an explicit `null`.
- Reconstitution through `restore` does not replay creation events.
- Domain events are versioned metadata facts: `Address.Created`, `Address.Updated`, `Address.DefaultChanged`, and `Address.Deleted`.
- Event payloads contain aggregate metadata and allowlisted change names only. Names, phone numbers, postal codes, and address text are deliberately excluded.

## EventAudit integration boundary

`AddressEventAuditPort` is the application-facing contract. `AddressEventAuditAdapter` maps Address domain events to versioned shared `DomainEventEnvelope` records and append-only `AuditRecord` facts through `TransactionalEventAuditAppender`.

The adapter requires an already-active MongoDB `ClientSession`. The appending service writes each event to the shared Outbox and its matching COMMITTED Audit fact using that same session. If either append fails, the caller must abort the business transaction. The caller must clear aggregate events only after the encompassing transaction commits; it must not clear events after an aborted or failed transaction.

The adapter registers strict version-1 schemas for all Address event names. Its audit details contain only aggregate ID, aggregate version, and domain-event ID. No raw address or contact data is sent to EventAudit.

The adapter is a composition boundary, not a dependency of the Address domain. The legacy HTTP/service/repository flow is not yet switched to this aggregate; doing that requires the transactional repository and application-command integration step. Until that integration is completed, the legacy endpoints do not claim transactional EventAudit coverage.

## Modularity and extension points

Country-neutral concepts are represented by value objects:
- `CountryCode`: ISO alpha-2 syntax.
- `AddressLocation`: province/city and optional district/region, with stable catalog IDs separate from display names.
- `AddressDetails`: address line and optional street/alley/plaque/unit/building/delivery instructions.
- `CountryPostalCode`: strict Iranian 10-digit validation and conservative syntax validation elsewhere.
- `BuyerIdentity` and `RecipientIdentity`: independent contact snapshots.
- `AddressValidationPolicy`: country/market-specific validation extension contract.

Country-specific rules and geography catalogs must be added as adapters/policies. Do not embed Iran-only assumptions in shared value objects, and do not claim the generic postal-code syntax is a complete validator for every country.

Future address capabilities (for example delivery zones, geocoding, address verification, serviceability, address labels, or policy-driven restrictions) should be separate domain services/policies behind explicit contracts. They must not be added as PCC dependencies. A future PCC integration, if needed, belongs in an outer composition/administration adapter and must not become a dependency of the Address domain.

## Stage boundary

This stage adds the complete core aggregate and the transactional EventAudit adapter, but does not yet replace the legacy `Address` aggregate, Mongo schema/mapper/repository, HTTP DTOs, or service/controller flow. No database migration or destructive schema change is part of this stage.

The Address domain tests run through CI:
`pnpm run test:address-domain`.


## Stage B — transactional persistence foundation

Stage B starts the application-integration cutover without replacing the legacy HTTP flow yet.

- The new aggregate is persisted in the separate `address_aggregates` collection. The legacy `addresses` collection, its ObjectId identifiers, and its documents are not migrated, rewritten, or deleted.
- `AddressAggregateRepositoryPort` and `AddressUnitOfWorkPort` are application-facing boundaries. MongoDB implementations are infrastructure adapters.
- Repository writes require an active transaction and use optimistic aggregate-version matching. Pending domain events remain on the aggregate until the application transaction has committed successfully.
- The collection enforces unique aggregate identity and at most one non-deleted default address per owner. A default switch must unmark the prior default and mark the new one inside the same transaction.
- Buyer and recipient snapshots are independently persisted and reconstructed. The recipient-is-buyer flag is restored through `RecipientIdentity.sameAsBuyer`, not by trusting two potentially divergent copies.
- The Mongo unit of work uses snapshot reads, primary routing, and majority write concern. Its callback may be retried by the MongoDB driver and therefore must contain only transactional reads and writes.
- Integration tests run against a dedicated database whose name explicitly contains `test`; they cover round-trip mapping, transaction rollback, optimistic concurrency, default uniqueness/switching, soft deletion, and preservation of pending events.

This is the persistence foundation only. The legacy controller/service still uses the legacy entity and currently retains its previous customer-role check. Do not claim that the public Address API has been cut over, that legacy records are visible through the new aggregate repository, or that legacy endpoint writes are covered by the new EventAudit adapter. The next integration increment must add transactional application commands, connect the adapter to the real shared EventAudit composition, and only then plan a compatibility-safe API cutover. No destructive migration is part of Stage B.
