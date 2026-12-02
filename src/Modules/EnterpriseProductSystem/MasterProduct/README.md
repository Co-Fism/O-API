# MasterProduct

Canonical identity and public catalog content for a product across the platform.

Owns stable title, normalized description, category, brand/model/series/MPN, global identifiers, tags, canonical media, lifecycle status and SEO content.

Does not own seller identity, seller-specific price, stock, fulfillment, or unapproved seller submissions.

Only authorized catalog operators may create or publish a new canonical record. Seller-proposed edits must pass ProductSubmission and ProductApproval before changing canonical data.

The existing implementation in `src/Modules/EnterpriseProduct` is the migration source for this context and will be relocated after its module dependencies and relative imports are migrated.
