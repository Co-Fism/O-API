# Enterprise Product System

Enterprise Product System is the product-centric commerce boundary. MasterProduct is the canonical catalog identity; seller submissions are proposals, not published catalog records.

## Core rules

- Public catalog reads resolve through approved MasterProduct records.
- Sellers submit product data with a deliberately smaller input contract. Submitted data is untrusted proposal data and never mutates MasterProduct directly.
- Matching an existing MasterProduct requires an explicit approval decision with actor, source, confidence/evidence, reason and audit history.
- A genuinely new product is created by an authorized catalog operator (human admin/developer or an approved automation actor) after content and SEO generation/review.
- Product edits follow the same submission, matching and approval lifecycle as initial creation.
- Operational offer changes (price, stock and fulfillment data) are separate from identity/content changes and will have their own policy.
- Seller identity/security data remains in User. Public storefront/profile data belongs to Seller and references User by userId.
- Seller offers are owned by sellerId and point to MasterProduct. Price and stock are offer-level facts.

## Bounded contexts

- `MasterProduct/`: canonical catalog identity and public content; the center of the system.
- `ProductSubmission/`: seller-originated create/edit proposals and immutable revisions.
- `ProductMatching/`: candidate discovery and approval-gated association.
- `ProductApproval/`: decisions, reviewer provenance and audit trail.
- `Seller/`: public storefront profile, linked to User by userId.
- `SellerProduct/`: seller's approved listing/offer, keyed by sellerId and masterProductId.
- `ProductAttributes/`: category-driven attribute definitions and typed values.
- `ProductContent/`: content generation, SEO policy and editorial review.

## Migration note

The legacy Product module is still consumed by Cart, Order, Reviews and the application root. It must not be physically removed until those contracts are migrated to this system. Existing stock, price, image and domain-event behavior is being inventoried before replacement. The previous EnterpriseProduct implementation is retained as a migration source until MasterProduct is relocated and its imports/module wiring are verified.

This branch is an architectural foundation, not a claim that the workflows are production-complete.
