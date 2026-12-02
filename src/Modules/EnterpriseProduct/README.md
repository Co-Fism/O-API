# Enterprise Product Catalog — Master Product Base

This module introduces the channel-agnostic canonical **Master Product** identity. It is separate from seller-owned product listings and contains no seller price or stock.

## Domain model

- Canonical identity: title, category, brand, model, series and manufacturer part number (MPN).
- Optional external identifiers: GTIN, EAN, UPC, ISBN, brand SKU and other issuer-scoped identifiers. Their type is represented by `MasterProductIdentifierType` enum; each identifier is an immutable `MasterProductIdentifier` Value Object that owns normalization, validation and equality.
- Creator identity is an immutable `MasterProductCreator` Value Object. Creator roles are represented by `MasterProductCreatorRole` enum; no string-literal union types are used for these domain concepts.
- Composite domain values are exposed as Value Objects from the aggregate and converted to primitive persistence shapes only inside the mapper.
- Master lifecycle: ACTIVE, OUT_OF_STOCK, EXPIRED, DISCONTINUED and ARCHIVED.
- **OUT_OF_STOCK is an inventory-derived status, not a manually editable lifecycle state.** The core Products domain calculates aggregate stock across all linked seller products and calls the Master Product inventory synchronization operation. Zero aggregate stock sets OUT_OF_STOCK; positive stock restores ACTIVE unless the product is EXPIRED, DISCONTINUED or ARCHIVED. Master Product never calculates or mutates seller stock itself.
- Expiration is represented by `expiresAt`; lifecycle transitions are explicit domain operations.
- Creation and catalog editing are restricted in the application layer to ADMIN and DEVELOPER actors.

## Inventory ownership and deletion

The core Products module is the source of truth for seller-level stock. A future inventory integration must calculate aggregate stock across every seller listing/offer linked to the canonical Master Product.

Deletion is exposed through the application service and restricted to a high-access admin/owner or developer. It requires an `IMasterProductDeletionPolicy` supplied by the core Products/Inventory domain. That policy must verify aggregate stock is exactly zero and coordinate the check with concurrent stock mutations (for example, through a shared transaction/lock or versioned deletion reservation). A check-then-delete without concurrency protection is not sufficient. Until the Products domain supplies this policy and links seller products to MasterProduct, the service deliberately rejects deletion (fail-closed).

## Dynamic category attributes

Attribute definitions are a separate domain module, not hard-coded fields on Master Product or Product. Definitions are scoped to a category and can describe data types, validation constraints, units, allowed values, requiredness and variant participation. Product/variant values reference these definitions by stable IDs. The model is client-agnostic and can be consumed by web, mobile, APIs or other channels without UI-specific metadata.

## Persistence

MongoDB collection: `master_products`. Initial indexes support category/status browsing, brand/model lookup and identifier lookup. Identifier uniqueness across different master products will be enforced by the matching/approval workflow rather than a naïve multikey unique index. Domain validation uses the shared `DomainException` hierarchy. Inventory synchronization raises a typed domain event through the existing AggregateRoot event collection; the application service publishes it with Nest EventEmitter2 after persistence.

## Deliberately deferred

Variants, seller profiles, offers, tagging, matching/approval queues, public API controllers and client-specific presentation are separate iterations. This module is independent of mobile, web and other client applications.
