# Enterprise Product Catalog — Base Model

This module introduces the canonical **Master Product** identity. It is intentionally separate from seller-owned product listings and does not contain price, inventory, seller ownership, or variant stock.

## Initial boundaries

- `MasterProduct` is the canonical catalog record shared by all sellers.
- Only actors recorded as `ADMIN` or `DEVELOPER` can create a master product through the domain factory.
- Seller submissions, product matching, matching approval, variants, offers, and tagging are intentionally not implemented in this first model.
- Product variants and seller offers will reference the master product in later iterations.
- The model is channel-agnostic: it has no mobile, web, or client-specific fields.

## Persistence

MongoDB collection: `master_products`

The initial indexes support category/status browsing and brand/model filtering. They are a starting point and should be refined against real query patterns before building read APIs.

## Next design iteration

Review the identity fields and lifecycle before adding repositories, application services, controllers, matching/approval workflows, or wiring this module into the application root.
