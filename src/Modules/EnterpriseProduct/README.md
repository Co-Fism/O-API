# Enterprise Product Catalog — Master Product Base

This module introduces the channel-agnostic canonical **Master Product** identity. It is separate from seller-owned listings and contains no seller price or stock.

## Domain model

- Canonical identity: title, category, brand, model, series and manufacturer part number (MPN).
- Optional external identifiers: GTIN, EAN, UPC, ISBN, brand SKU and other issuer-scoped identifiers. They are optional because not every product category has a globally assigned barcode.
- Lifecycle: ACTIVE, OUT_OF_STOCK, EXPIRED, DISCONTINUED and ARCHIVED.
- Expiration is represented by `expiresAt`; lifecycle transitions are explicit domain operations.
- Creation and catalog editing are restricted in the application layer to ADMIN and DEVELOPER actors.

## Application layer

`MasterProductApplicationService` implements create, read, update, lifecycle changes and guarded deletion. It derives creator identity from the authenticated actor supplied by the calling application boundary; callers must never accept creator role or actor ID from an untrusted request body.

Deletion is intentionally fail-closed. It requires a high-access admin/owner or developer and an injected `IMasterProductDeletionPolicy`. The Offer/Inventory module must implement that policy so it can verify aggregate stock is zero while coordinating with concurrent stock mutations. Until that integration exists, deletion remains disabled.

## Persistence

MongoDB collection: `master_products`. Initial indexes support category/status browsing, brand/model lookup and identifier lookup. Identifier uniqueness across different master products will be enforced by the matching/approval workflow rather than a naïve multikey unique index.

## Deliberately deferred

Variants, seller profiles, offers, tagging, matching/approval queues, public API controllers and client-specific presentation are separate iterations. This module is independent of mobile, web and other client applications.
