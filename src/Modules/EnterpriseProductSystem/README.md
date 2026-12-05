# Enterprise Product System (EPS)

EPS is the product-centric commerce boundary in O-API. It separates canonical product identity and public storefront data from seller-owned operational offers.

> **Implementation status:** the current NestJS module composition registers `MasterProductModule` and `SellerModule`. The other bounded contexts listed below are documented design boundaries, not complete/wired API workflows. EPS is an architectural foundation; it is not yet a full replacement for the legacy Product module.

## Implemented and wired contexts

### MasterProduct

The canonical identity for a catalog product. Its current module includes domain entities/value objects, MongoDB schema/repositories, application services, controllers, status management, identifiers, and tags.

Public catalog identity is intended to resolve through approved MasterProduct records. A seller's proposal must not directly mutate canonical product identity.

### Seller

Owns public storefront/profile data and references the account in User by `userId`. Current services support storefront creation, owner-scoped access and updates, public listing/search, status and verification controls, and seller tags.

Seller account identity and authentication remain in User. Seller storefront data belongs to EPS.

## Documented bounded contexts — not yet fully implemented

- `ProductSubmission/`: seller-originated product creation/edit proposals and immutable revisions. The current directory has a domain entity and design README, but no complete registered application workflow.
- `ProductMatching/`: candidate discovery and evidence-based matching. A match is not a final association.
- `ProductApproval/`: explicit decisions with actor, evidence, reason, and audit provenance.
- `ProductAttributes/`: category-driven typed attribute definitions and validation.
- `ProductContent/`: canonical content and SEO generation/review policies.
- `SellerProduct/`: seller-owned approved offers linked by `sellerId + masterProductId`; price and stock belong to the offer, not canonical identity.

These boundaries define the intended direction. Do not describe them as currently delivered APIs until their domain, application, infrastructure, module wiring, and tests are present.

## Core domain rules

- MasterProduct is the canonical catalog identity.
- Seller-provided product data is untrusted proposal material; it must not directly mutate MasterProduct.
- Matching an existing product requires an explicit approval decision with actor, evidence, reason, and audit history.
- A genuinely new canonical product requires an authorized catalog operator and the applicable content/review policy.
- Product identity/content changes are separate from seller operational offer changes such as price, stock, and fulfillment.
- Seller account identity/security remains in User; public storefront/profile data is owned by EPS and references User by `userId`.

## Legacy migration boundary

The legacy `Product` module remains active and is still consumed by Cart, Order, Reviews, and the root application. It must not be physically removed until those contracts are migrated and the existing stock, price, image, and domain-event behavior has been reconciled.

EPS is currently additive. Its presence does not imply that legacy catalog reads/writes have been cut over.
