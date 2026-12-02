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
Documents are uploaded with Multer (single file, 10 MiB cap). Images are decoded and normalized with Sharp (minimum 64×64, maximum 20 MP / 8000 px per side, resized within 3000×3000, EXIF orientation applied, JPEG quality 90); PDFs remain unchanged. All stored bytes use AES-256-GCM and private storage outside public/. At least one document is mandatory before final submission. ADMIN cannot list, inspect, or download DRAFT applications; DEVELOPER can. Configure PRIVATE_SELLER_DOCUMENT_KEY as 64 hex characters and PRIVATE_SELLER_DOCUMENT_DIR as a persistent private volume. All uploads are scanned through the injected malware-scanner port using the ClamAV adapter before private storage; scanner errors fail closed and never count as a clean verdict. Decision notifications and encrypted-document deletion jobs are persisted in embedded MongoDB outboxes with bounded retries. Notification delivery is at-least-once, so a provider timeout after acceptance can still produce a duplicate notification. Interrupted activation operations are reconciled after the processing lease expires.

## Operational visibility and review permissions

- `GET /users/operations/seller-applications` is the minimal tracking endpoint for support operations. It is available to `SUPPORT`, `BOT`, and `ADMIN` accounts whose level is `TRAINEE` or `STANDARD`.
- The tracking response contains only application ID, applicant name, national ID, phone number, status, submission time, and creation time. It never returns profile payloads, documents/document references, audit history, decision notes, or draft applications.
- `DRAFT` records are excluded even when requested as a status filter. The route is for submitted/operational follow-up, not draft or preview access.
- Full application review routes and administrative document downloads require `ADMIN` level `HIGH_ACCESS` or `OWNER`, or `DEVELOPER`. `DEVELOPER` retains draft visibility; privileged admins do not.

## Rejected application retention and re-application

A rejected application remains in the database for 30 days from `decidedAt`. After the retention period, a scheduled worker queues a re-application notice. A privileged administrator may also request early release through `DELETE /users/admin/seller-applications/:applicationId`; the route is restricted to DEVELOPER or ADMIN with HIGH_ACCESS/OWNER.

The re-application notice includes the previous sanitized rejection reason. The unique applicant record is deleted only after the email/SMS provider accepts the notice, so a failed notification does not silently unlock a new application. Delivery uses the existing durable notification outbox and bounded retry policy; delivery is at-least-once and can duplicate if a provider accepts a message but times out. Once the record is deleted, the applicant can create a new application. The same endpoint cannot release a non-REJECTED application or queue the release twice.

## Application retention policy

All application records except `COMPLETED` are retained for 30 days from the last meaningful applicant or reviewer action. Saving/editing a draft, uploading or replacing a document, submitting, responding to requested changes, and a human review/decision reset the retention clock. Page views, failed OTP attempts, notification retries, and scheduled jobs do not reset it.

- `DRAFT`: silently removed after 30 inactive days; no expiry message is sent.
- Other non-completed statuses: an expiry notice is queued to the applicant's available contact channel (email first, SMS fallback) with the reason. The notice must be accepted by the provider before personal data is detached and the application record is removed.
- `REJECTED`: remains on the existing re-application workflow, which sends the previous sanitized rejection reason before releasing the record.
- `COMPLETED`: retained as a permanent contract-like record.

Private documents are deleted through the durable cleanup outbox. The application record is removed only after all queued file deletions succeed. Failed delivery or file cleanup leaves the record for retry/operational recovery; it is not silently discarded. Expiry workers use compare-and-set conditions so a concurrent meaningful update is not overwritten.

## Applicant cancellation and application history

The applicant can cancel their own application through `DELETE /users/me/seller-applications/:applicationId`; the endpoint is authenticated, ownership-scoped, limited to USER/CUSTOMER, and throttled to two requests per minute. A DRAFT is hard-deleted together with its private encrypted files. After submission, cancellation clears the profile, verified contact, document references, previous audit details, decision data, and pending notification events; it retains only the minimal `CANCELLED_BY_APPLICANT` history record and queues encrypted-file deletion through the durable cleanup outbox. Administrators can see that history in the regular application list, without the applicant's submitted PII or document contents. The applicant cannot cancel a `REJECTED` or `COMPLETED` application.

Uploads, submission, cancellation, and seller activation use shared Redis locks where needed; MongoDB status compare-and-set prevents cancellation from overwriting a concurrent administrative decision. The cancellation route never accepts an applicant ID from the request body; it always uses the authenticated subject.

## One active application per applicant

An applicant may retain multiple historical records, but at most one record may have `isCurrent=true`. Cancelled submitted applications set `isCurrent=false`, remain visible to administrators, and no longer block a new draft. A DRAFT is physically deleted. REJECTED records continue to block a new application until the existing privileged release/30-day retention workflow has completed and the record is deleted. Other existing terminal statuses keep their current blocking behavior.

The unique MongoDB index is named `uniq_seller_application_per_applicant` and is now a partial unique index on records with `isCurrent=true`. Before deploying this version to an existing database, run:

```bash
MONGO_URI="..." pnpm run migrate:seller-application-unique-applicant
```

The migration reports duplicate active applicant groups and aborts without deleting or merging data. Existing records are marked current; resolve any duplicate groups deliberately, then rerun the migration. Rejection clears the applicant profile, verified contact, and document references while retaining the minimal application record and decision audit; encrypted document files are deleted from private storage.
