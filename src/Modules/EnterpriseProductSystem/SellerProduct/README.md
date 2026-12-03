# SellerProduct

Represents a seller's approved offer/listing for a canonical MasterProduct.

Key relationship: sellerId + masterProductId. Seller-specific price, stock, color/variant selection, permitted offer attributes, seller media and fulfillment terms live here.

A seller listing is not a second canonical product page. Public title, SEO, tags and canonical description resolve from MasterProduct; seller pages filter approved offers by sellerId.

Price and inventory are operational data and should not require the same approval path as identity/content edits, subject to separate risk controls.
