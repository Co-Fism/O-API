# Seller

Owns public storefront data, not account credentials or private identity.

Seller references User with userId and has its own sellerId. Public fields include storefront name, public address, description, logo/media, public status and derived reputation/rating. Ratings and performance metrics must be calculated from trusted platform activity, not freely supplied by the seller.

The model should not assume one User can own only one storefront unless a later business rule explicitly requires it.
