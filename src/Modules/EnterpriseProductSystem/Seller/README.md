# Seller Module

The Seller module owns public storefront information and seller-facing
operations. Authentication credentials and private identity information
remain in the User module.

## Ownership model

- A seller is an independent storefront with its own sellerId.
- A single user may own multiple sellers.
- The seller owner is referenced through ownerUserId.
- New sellers start in PENDING_REVIEW and UNVERIFIED states.

## Responsibilities

- Store public seller profile information.
- Manage seller status and verification status.
- Expose approved seller-to-master-product associations.
- Keep ratings and operational metrics as platform-derived data.

## API

| Method | Route | Description |
| --- | --- | --- |
| POST | /sellers | Create a storefront |
| GET | /sellers | List accessible storefronts |
| GET | /sellers/:sellerId | Get a storefront |
| PATCH | /sellers/:sellerId | Update storefront information |
| PATCH | /sellers/:sellerId/status | Update seller status |
| PATCH | /sellers/:sellerId/verification | Update verification status |
| GET | /sellers/:sellerId/products | List approved product links |

## Product associations

The seller_product_links collection is currently a read-side association.
The Product Approval workflow must become its authoritative writer when that
bounded context is implemented. Until then, this endpoint should not be
considered a complete seller catalog integration.

## Metrics

Rating and performance metrics are modeled as platform-derived values.
They are not yet calculated or synchronized from orders and seller activity.
