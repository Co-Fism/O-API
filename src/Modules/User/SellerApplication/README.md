# Seller Application

A three-stage workflow for promoting an authenticated USER/CUSTOMER into SELLER.

1. Applicant: draft, private documents, contact OTP, submit.
2. Admin/Developer: review, request changes, approve, reject.
3. Applicant: authenticated session, step-up OTP, create credentials, activate within 15 days.

The applicant remains USER/CUSTOMER until activation completes. Rejected, declined, or expired applications do not promote the account.

## Domain model
- Domain/Entities/SellerApplication.entity.ts is the aggregate root and lifecycle state machine.
- Domain/ValueObjects validates profile snapshots, private-document references, and review decisions.
- Domain/Enums owns lifecycle and actor types.
- Domain/Events describes creation, submission, decisions, and activation.
- Domain/Exceptions extends the shared DomainException.

MongoDB schema is persistence-only; HTTP DTOs are transport contracts, not domain models.

## Documents and security
Documents are uploaded with Multer (single file, 10 MiB cap). Images are decoded and normalized with Sharp (minimum 300×300, maximum 20 MP / 8000 px per side, resized within 3000×3000, EXIF orientation applied, JPEG quality 90); PDFs remain unchanged. All stored bytes use AES-256-GCM and private storage outside public/. At least one document is mandatory before final submission. ADMIN cannot list, inspect, or download DRAFT applications; DEVELOPER can. Configure PRIVATE_SELLER_DOCUMENT_KEY as 64 hex characters and PRIVATE_SELLER_DOCUMENT_DIR as a persistent private volume. Virus/malware scanning is not implemented and must be added before production document intake. Notification delivery is not backed by a transactional outbox yet. MongoDB/Redis promotion and token revocation require operational reconciliation for crash recovery.
