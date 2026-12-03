# MasterProduct

Canonical identity and public catalog content for a product across the platform.

This folder contains the relocated implementation previously hosted by `Modules/EnterpriseProduct`.

Owns stable title, normalized description, category, brand/model/series/MPN, global identifiers, tags, canonical media, lifecycle status and SEO content.

Does not own seller identity, seller-specific price, stock, fulfillment, or unapproved seller submissions.

Only authorized catalog operators may create or publish a new canonical record. Seller-proposed edits must pass ProductSubmission and ProductApproval before changing canonical data.

The module is registered through `EnterpriseProductSystemModule`; its module entry point is `MasterProduct.module.ts`.
