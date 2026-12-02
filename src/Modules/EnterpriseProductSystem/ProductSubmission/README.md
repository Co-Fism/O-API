# ProductSubmission

Receives seller-originated product creation and edit proposals.

A submission stores sellerId, submitting userId, optional target masterProductId, raw proposed fields, submission kind, status, revision number, timestamps and validation findings.

Submission data is immutable per revision. Editing a pending submission creates a new revision or supersedes it; it never mutates MasterProduct directly.

Initial lifecycle proposal: DRAFT -> PENDING_REVIEW -> MATCHING -> AWAITING_APPROVAL -> APPROVED | REJECTED | NEEDS_SELLER_CHANGES.
