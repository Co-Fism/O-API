# Address Domain Foundation

## Boundary

The Address domain is an independent business capability. It MUST NOT import or depend on Platform Control Center (PCC), NestJS, HTTP DTOs, Mongoose, Redis, or infrastructure adapters.

Address owns saved delivery-location data and recipient details. It does not own account identity, authorization roles, buyer lifecycle, order state, shipping-provider execution, or platform governance.

- The User/Identity capability remains authoritative for the account holder's canonical identity.
- Address stores a buyer identity snapshot for the address-book context; it is distinct from the recipient snapshot.
- The recipient may be another person. The `RecipientIdentity.sameAsBuyer` factory is the only way to mark recipient as buyer, ensuring copied name and phone values are identical at construction time.
- Order/Checkout must create its own immutable buyer and recipient snapshots at order placement. It must not depend on a mutable saved Address record for historical order data.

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

This foundation does not yet replace the legacy `Address` aggregate, Mongo schema/mapper/repository, HTTP DTOs, or service/controller flow. Those remain compatibility surfaces for the next implementation steps. No database migration or destructive schema change is part of this stage.

The domain tests run through the repository CI step:
`pnpm exec tsx --test tests/address-domain-foundation.test.mjs`.
