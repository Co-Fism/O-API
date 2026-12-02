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
- Expose public storefront discovery and approved storefront products.
- Manage seller profile, status and verification through protected endpoints.
- Keep ratings and operational metrics as platform-derived data.

## Public API (no authentication)

| Method | Route | Description |
| --- | --- | --- |
| GET | /sellers | List active public storefronts |
| GET | /sellers/:sellerIdOrSlug | Get an active public storefront profile |
| GET | /sellers/:sellerId/products | List approved products of an active storefront |

Public profile responses use an explicit allowlist and do not expose ownerUserId,
support email/phone, verification internals, or private account data. Only ACTIVE
storefronts are discoverable publicly. Only APPROVED product links are listed.

## Protected API

| Method | Route | Description |
| --- | --- | --- |
| POST | /sellers | Create a storefront |
| GET | /sellers/mine | List storefronts visible to the authenticated operator |
| GET | /sellers/:sellerId/manage | Get the full managed storefront record |
| PATCH | /sellers/:sellerId | Update storefront information |
| PATCH | /sellers/:sellerId/status | Update seller status |
| PATCH | /sellers/:sellerId/verification | Update verification status |
| GET | /sellers/:sellerId/products/manage | List approved products in management context |

## Product associations

The seller_product_links collection is currently a read-side association.
The Product Approval workflow must become its authoritative writer when that
bounded context is implemented. Until then, these endpoints are not a complete
seller catalog integration.

## Metrics

Rating and performance metrics are modeled as platform-derived values.
They are not yet calculated or synchronized from orders and seller activity.


## Seller tags

Seller tags are descriptive labels managed by platform admins and developers.
They are not ratings and do not affect the seller's numeric rating or operational
metrics. AI agents cannot assign or remove tags. Each assignment stores its
source, actor id, and timestamp. Tags are included in both managed and public
seller profiles.

| Method | Route | Description |
| --- | --- | --- |
| POST | /sellers/:sellerId/tags | Assign a tag (admin/developer only) |
| DELETE | /sellers/:sellerId/tags/:tagKey | Remove a tag (admin/developer only) |

Example request:

```json
{
  "key": "platform-recommended",
  "label": "پیشنهاد سایت"
}
```
