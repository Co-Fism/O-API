# Enterprise Product Catalog — Master Product Base

This module introduces the channel-agnostic canonical **Master Product** identity. It is separate from seller-owned product listings and contains no seller price or stock.

## Domain model

- Canonical identity: title, category, brand, model, series and manufacturer part number (MPN).
- Optional external identifiers: GTIN, EAN, UPC, ISBN, brand SKU and other issuer-scoped identifiers. Their type is represented by `MasterProductIdentifierType` enum; each identifier is an immutable `MasterProductIdentifier` Value Object that owns normalization, validation and equality.
- Creator identity is an immutable `MasterProductCreator` Value Object. Creator roles are represented by `MasterProductCreatorRole` enum; no string-literal union types are used for these domain concepts.
- Composite domain values are exposed as Value Objects from the aggregate and converted to primitive persistence shapes only inside the mapper.
- Master lifecycle: ACTIVE, OUT_OF_STOCK, EXPIRED, DISCONTINUED and ARCHIVED.
- **OUT_OF_STOCK is designed as an inventory-derived status, not a manually editable lifecycle state.** The Master Product synchronization operation is ready, but the Products-to-MasterProduct relation and aggregate-stock caller are not connected yet. Once connected, Products will calculate aggregate stock across all linked seller offers and call this operation. Zero aggregate stock sets OUT_OF_STOCK; positive stock restores ACTIVE unless the product is EXPIRED, DISCONTINUED or ARCHIVED. Master Product never calculates or mutates seller stock itself.
- Expiration is represented by `expiresAt`; lifecycle transitions are explicit domain operations.
- Creation and catalog editing are restricted in the application layer to ADMIN and DEVELOPER actors.

## Inventory ownership and deletion

The core Products module remains the source of truth for seller-level stock. The current Product model does not yet contain `masterProductId`, so aggregate stock cannot currently be calculated across seller listings for a Master Product. That integration is the remaining prerequisite for live inventory synchronization and operational deletion.

Deletion is exposed through the application service and restricted to a high-access admin/owner or developer. It requires an `IMasterProductDeletionPolicy` supplied by the core Products/Inventory domain. That policy must verify aggregate stock is exactly zero and coordinate the check with concurrent stock mutations (for example, through a shared transaction/lock or versioned deletion reservation). A check-then-delete without concurrency protection is not sufficient. Until the Products domain supplies this policy and links seller products to MasterProduct, the service deliberately rejects deletion (fail-closed).

## Dynamic category attributes

Attribute definitions are a separate domain module, not hard-coded fields on Master Product or Product. Definitions are scoped to a category and can describe data types, validation constraints, units, allowed values, requiredness and variant participation. Product/variant values reference these definitions by stable IDs. The model is client-agnostic and can be consumed by web, mobile, APIs or other channels without UI-specific metadata.

## Persistence

MongoDB collections: `master_products` and `master_product_tags`. Product indexes cover full-text search, category/status/date filtering, normalized brand/model/series facet keys, tag filtering, supported sort orders and identifier lookup. Tag indexes cover unique slug, group/active/name browsing and full-text search. Identifier uniqueness across different master products will be enforced by the matching/approval workflow rather than a naïve multikey unique index. Domain validation uses the shared `DomainException` hierarchy. Inventory synchronization raises a typed domain event through the existing AggregateRoot event collection; the application service publishes it with Nest EventEmitter2 after persistence.

## Deliberately deferred

Variants, seller profiles/offers, matching and approval queues, and dynamic category-attribute definition management remain separate iterations. The Master Product and Tag administration APIs are implemented. The module remains independent of mobile, web and other client applications.

## HTTP API

The module is registered in the root application and exposes authenticated REST endpoints:

- `/master-products`: create, list/search, read by ID, partial update, lifecycle status change and guarded delete.
- `/master-product-tags`: create, search/list, update and reversible deactivation.

All endpoints require an authenticated `ADMIN` or `DEVELOPER` role. Application-level authorization additionally rejects `ADMIN` accounts whose `adminLevel` is `TRAINEE`; other admin levels and developers can use the catalog. The access token now carries the administrator level, so administrators must sign in again to receive the new claim. Deletion retains the stricter HIGH_ACCESS/OWNER or DEVELOPER rule and remains fail-closed until the Products inventory deletion policy is connected.

### List/search query

`GET /master-products` supports:

- `page`, `limit` (default 1 / 25; maximum 100 per page)
- `q` full-text search across title, description, brand, model, series and MPN
- `categoryId`, `status`, `brand`, `model`, `series`
- `tagIds=id1,id2` and `tagMatch=any|all`
- `createdFrom`, `createdTo` (ISO date-time)
- `sortBy=createdAt|updatedAt|title|brand|status|relevance`, `sortOrder=asc|desc` (relevance requires `q`)
- `fields=id,title,status,brand,tagIds` to shape each returned product for a frontend view

Brand/model/series facet filters use persisted normalized keys for case-insensitive indexed equality. The list response includes pagination metadata, applied filters and the available response-field list; `fields` shapes the response without exposing raw MongoDB projection or sort expressions. Single-item reads accept the same comma-separated `fields` selector. Unknown field names are ignored and `id` is always retained.

### Tag model

Tags are first-class reusable records backed by a `MasterProductTag` domain entity and a `MasterProductTagSlug` Value Object, persisted in `master_product_tags`, not arbitrary strings embedded in a product. Slugs support Unicode letters and numbers, including Persian names. Each tag has a unique normalized slug, display name, description, optional hex color, group, active flag, creator and timestamps. Products store tag IDs, allowing many-to-many reuse and fast tag filtering. Inactive tags cannot be newly assigned but remain readable on existing products. The tag DELETE endpoint performs reversible deactivation rather than hard deletion, preventing dangling references and preserving historical catalog metadata. Tag list and product list queries have text and compound indexes for their supported access patterns.

### Index strategy

Master products have text search plus compound indexes for category/status/creation time, status/update time, tag/status/creation time, and brand/model/status. Tags have unique slug, group/active/name, and text indexes. Query sorting is allowlisted to fields with defined API semantics; arbitrary client-provided MongoDB sort/projection expressions are never passed through.
