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
Documents are uploaded with Multer (single file, 10 MiB cap). Images are decoded and normalized with Sharp (minimum 64×64, maximum 20 MP / 8000 px per side, resized within 3000×3000, EXIF orientation applied, JPEG quality 90); PDFs remain unchanged. All stored bytes use AES-256-GCM and private storage outside public/. At least one document is mandatory before final submission. ADMIN cannot list, inspect, or download DRAFT applications; DEVELOPER can. Configure PRIVATE_SELLER_DOCUMENT_KEY as 64 hex characters and PRIVATE_SELLER_DOCUMENT_DIR as a persistent private volume. Virus/malware scanning is not implemented and must be added before production document intake. Decision notifications and encrypted-document deletion jobs are persisted in embedded MongoDB outboxes with bounded retries. Notification delivery is at-least-once, so a provider timeout after acceptance can still produce a duplicate notification. Interrupted activation operations are reconciled after the processing lease expires.

## Operational visibility and review permissions

- `GET /users/operations/seller-applications` is the minimal tracking endpoint for support operations. It is available to `SUPPORT`, `BOT`, and `ADMIN` accounts whose level is `TRAINEE` or `STANDARD`.
- The tracking response contains only application ID, applicant name, national ID, phone number, status, submission time, and creation time. It never returns profile payloads, documents/document references, audit history, decision notes, or draft applications.
- `DRAFT` records are excluded even when requested as a status filter. The route is for submitted/operational follow-up, not draft or preview access.
- Full application review routes and administrative document downloads require `ADMIN` level `HIGH_ACCESS` or `OWNER`, or `DEVELOPER`. `DEVELOPER` retains draft visibility; privileged admins do not.

## Rejected application retention and re-application

A rejected application remains in the database for 30 days from `decidedAt`. After the retention period, a scheduled worker queues a re-application notice. A privileged administrator may also request early release through `DELETE /users/admin/seller-applications/:applicationId`; the route is restricted to DEVELOPER or ADMIN with HIGH_ACCESS/OWNER.

The re-application notice includes the previous sanitized rejection reason. The unique applicant record is deleted only after the email/SMS provider accepts the notice, so a failed notification does not silently unlock a new application. Delivery uses the existing durable notification outbox and bounded retry policy; delivery is at-least-once and can duplicate if a provider accepts a message but times out. Once the record is deleted, the applicant can create a new application. The same endpoint cannot release a non-REJECTED application or queue the release twice.

## One application per applicant

Each applicant may have exactly one record in `seller_applications`, regardless of lifecycle status (including DRAFT, REJECTED, DECLINED, EXPIRED, or COMPLETED). Saving a draft reuses the applicant's existing editable record; any non-editable existing record blocks creation of another one. A new application is allowed only after the previous record has been explicitly removed from this collection.

The unique MongoDB index is named `uniq_seller_application_per_applicant`. Before deploying this version to an existing database, run:

```bash
MONGO_URI="..." pnpm run migrate:seller-application-unique-applicant
```

The migration reports duplicate applicant groups and aborts without deleting or merging data. Resolve any duplicates deliberately, then rerun the migration. Rejection clears the applicant profile, verified contact, and document references while retaining the minimal application record and decision audit; encrypted document files are deleted from private storage.
