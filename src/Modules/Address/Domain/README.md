# Address Module

## Responsibility boundary

Address owns saved delivery destinations, country-aware address validation, address-scoped sender/recipient snapshots, default-address lifecycle, optimistic concurrency, and Address domain events.

Address does not own:
- the canonical account full name, authentication, sessions, or token issuance (User);
- checkout or order lifecycle (Order);
- payment, cart, seller, or platform-governance policy;
- PCC administration or approval workflows.

The module has no PCC runtime dependency. Country policies are loaded from validated JSON files. A future PCC adapter may become a replaceable policy source only after PCC exposes a stable authorization and policy-source contract.

## Public API

The sole Address HTTP surface is `/addresses/v2`:

| Method | Route | Purpose |
|---|---|---|
| POST | `/addresses/v2` | Create |
| GET | `/addresses/v2` | Cursor-paginated list |
| GET | `/addresses/v2/default` | Read default |
| GET | `/addresses/v2/:id` | Read one owned address |
| PATCH | `/addresses/v2/:id` | Version-checked update |
| POST | `/addresses/v2/:id/default` | Switch default |
| DELETE | `/addresses/v2/:id?expectedVersion=N` | Soft delete |

The owner is always derived from the authenticated principal. Cross-owner reads and writes fail closed. There is no legacy `/addresses` controller or implicit route redirect.

## Domain and identity

- `AddressId` is the canonical lowercase 24-hex representation of a BSON ObjectId. The Domain uses the standalone `bson` package and does not depend on Mongoose or MongoDB driver APIs.
- `AddressAggregate` owns the address destination, owner reference, buyer/recipient snapshots, default and soft-delete state, timestamps, version, and domain events.
- Buyer identity is read from User. A sender name selected for an address is an address-scoped snapshot; it must never overwrite an existing canonical User full name.
- Recipient identity is independent. `sameAsBuyer` is an explicit invariant, not inferred from coincidentally equal names or phone numbers.
- Updates are no-op aware and require the expected aggregate version.

## Country policy

- JSON policy files define country-specific required/optional fields, bounded lengths, dynamic regular expressions, normalization, postal-code and phone behavior, address rendering, locale/direction, and geography catalogs.
- Iran is the default policy. Other enabled country policies are explicit and versioned.
- Invalid policy files, disabled/missing country codes, invalid regex rules, or invalid geography catalogs fail closed. Client requests cannot submit or override policy configuration.
- Runtime policy loading and validation remain in Address; PCC is not required for local or normal operation.

## Persistence and EventAudit

- Active aggregates are stored in `address_aggregates`; Infrastructure alone maps canonical AddressId values to BSON ObjectId.
- Aggregate mutation, Outbox append, and COMMITTED Audit append share one Mongo transaction through an opaque Application transaction context.
- Missing EventAudit composition fails closed. Domain event payloads contain metadata only and exclude names, phone numbers, postal codes, and address text.
- Historical EventAudit v1 UUID envelopes remain readable; new Address events use the canonical v2 identity contract.

## User and Order integration

- User owns canonical identity, profile completion, session revocation, and replacement token issuance.
- The `ADDRESS_SENDER_PROFILE_COMPLETION_ENABLED` switch controls completion of an incomplete User profile. When disabled, the supplied sender name remains address-scoped. An existing User full name is never overwritten by an address-specific sender name.
- Order resolves the owned aggregate at checkout and stores an immutable shipping snapshot. Historical Orders never resolve a live Address record and their `addressId` and `shippingAddress` values are not rewritten by Address migration.

## Legacy retirement and data retention

The legacy `/addresses` controller, service, repository port/adapter, Mongoose schema, mapper, and legacy Domain entity/value objects are retired from runtime composition. AddressModule registers only the aggregate controller and `address_aggregates` persistence model.

The historical MongoDB `addresses` collection is not dropped or rewritten by this code change. The Phase 7.3 reconciliation runner may inspect legacy rows and quarantine them; it does not invent missing country, geography, or sender data and does not copy legacy rows into active aggregates. Any future archival or physical collection drop requires a separate retention/backup approval and explicit operation.

## Verification

- `pnpm run test:address-domain`
- `pnpm run test:address-persistence`
- `pnpm run test:address-application`
- `pnpm run test:address-country-policy-config`
- `pnpm run test:order-address-integration`
- `pnpm run test:address-migration`

The integration suites require dedicated Mongo replica-set databases whose names explicitly contain `test`. They must not silently skip when their required database is unavailable.
