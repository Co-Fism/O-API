# Seller Application

> **O-API v0.32.0 development snapshot.** SellerApplication has been relocated to its own module and removed from `UserModule`, but it is intentionally dormant: `SellerApplicationModule` is not imported by `AppModule`. Applicant identity, authentication, account-control and User access integration must wait for the official User Gateway. Seller activation is fail-closed while that Gateway is unavailable. This source snapshot is not a production-readiness or enabled-runtime claim.

A three-stage seller onboarding workflow. Its business lifecycle belongs to SellerApplication; any User identity/access transition must be performed later through the official User Gateway. SellerApplication's own dedicated Gateway is also a required future module boundary and is not implemented/registered in this dormant snapshot.

1. Applicant: draft, private documents, contact OTP, submit.
2. Admin/Developer: review, request changes, approve, reject.
3. Applicant: after the official User Gateway is available, authenticated step-up OTP, credential update and activation within the policy window. This stage is currently disabled.

The applicant remains USER/CUSTOMER until a separately governed activation operation completes. Rejected, declined, or expired applications do not promote the account. No Seller Role/Level provisioning is performed by PCCUsers.

## Current separation and runtime status

> **Contract qualification:** The `/users/.../seller-applications` route strings documented in this historical v0.32.0 source snapshot are not an accepted external Gateway contract. The module is dormant and these endpoints are not exposed by the running API. When enabled, applicant/reviewer operations must be exposed through the SellerApplication-owned Gateway; User identity, credential and access transitions must use the User Gateway. Do not preserve a `/users/...` route prefix as an architectural ownership shortcut.

- Source ownership is `src/Modules/SellerApplication`; the User module no longer registers SellerApplication controllers, schemas, providers or middleware.
- `SellerApplicationModule` is deliberately absent from `AppModule`; endpoints described below are not exposed by the running API while the module is dormant.
- `PCCSellerApplication` owns the verification policy source under its own module boundary. Dynamic policy persistence, governed policy-management commands and policy-change audit are not yet implemented. Until the User Gateway and formal contracts are ready, identity lookup, reviewer authorization, activation, User credential mutation and User access changes must not be wired through direct User/PCCUsers services or repositories.
- The current service rejects activation with HTTP 503 and the stale-activation recovery worker does not attempt User/PCCUsers provisioning. Existing data and outbox state must remain intact during this dormant period.

## Domain model
- Domain/Entities/SellerApplication.entity.ts is the aggregate root and lifecycle state machine.
- Domain/ValueObjects validates profile snapshots, private-document references, and review decisions.
- Domain/Enums owns lifecycle and actor types.
- Domain/Events describes creation, submission, decisions, and activation.
- Domain/Exceptions extends the shared DomainException.

MongoDB schema is persistence-only; HTTP DTOs are transport contracts, not domain models.

## Documents and security
Documents are uploaded with Multer (single file, 10 MiB cap). Images are decoded and normalized with Sharp (minimum 64×64, maximum 20 MP / 8000 px per side, resized within 3000×3000, EXIF orientation applied, JPEG quality 90); PDFs remain unchanged. All stored bytes use AES-256-GCM and private storage outside public/. At least one document is mandatory before final submission. ADMIN cannot list, inspect, or download DRAFT applications; DEVELOPER can. Configure PRIVATE_SELLER_DOCUMENT_KEY as 64 hex characters and PRIVATE_SELLER_DOCUMENT_DIR as a persistent private volume. All uploads are scanned through the injected malware-scanner port using the ClamAV adapter before private storage; scanner errors fail closed and never count as a clean verdict. Decision notifications and encrypted-document deletion jobs are persisted in embedded MongoDB outboxes with capped exponential backoff and automatic retry of failed items. Notification delivery is at-least-once, so a provider timeout after acceptance can still produce a duplicate notification. Interrupted activation operations are reconciled after the processing lease expires.

## Operational visibility and review permissions

- `GET /users/operations/seller-applications` is the minimal tracking endpoint for support operations. It is available to `SUPPORT`, `BOT`, and `ADMIN` accounts whose level is `TRAINEE` or `STANDARD`.
- The tracking response contains only application ID, applicant name, national ID, phone number, status, submission time, and creation time. It never returns profile payloads, documents/document references, audit history, decision notes, or draft applications.
- `DRAFT` records are excluded even when requested as a status filter. The route is for submitted/operational follow-up, not draft or preview access.
- Full application review routes and administrative document downloads require `ADMIN` level `HIGH_ACCESS` or `OWNER`, or `DEVELOPER`. `DEVELOPER` retains draft visibility; privileged admins do not.

## Rejected application retention and re-application

A rejected application follows the same 30-day-from-last-meaningful-activity retention policy as every other non-completed application. Its expiry notice includes the previous sanitized rejection reason. A privileged administrator may also request early release through `DELETE /users/admin/seller-applications/:applicationId`; the route is restricted to DEVELOPER or ADMIN with HIGH_ACCESS/OWNER.

The unique applicant record is deleted only after the email/SMS provider accepts the applicable notice and all private-document cleanup jobs succeed. Failed notification and cleanup jobs remain retryable through the durable outboxes; delivery is at-least-once and can duplicate if a provider accepts a message but times out. Once the record is deleted, the applicant can create a new application. The early-release endpoint cannot release a non-REJECTED application or queue the release twice.

## Application retention policy

All application records except `COMPLETED` are retained for 30 days from the last meaningful applicant or reviewer action. Saving/editing a draft, uploading or replacing a document, submitting, responding to requested changes, and a human review/decision reset the retention clock. Page views, OTP dispatch/failed proofs, notification retries, and scheduled jobs do not reset it.

- `DRAFT`: silently removed after 30 inactive days; no expiry message is sent.
- Other non-completed statuses: an expiry notice is queued to the applicant's available contact channel (email first, SMS fallback) with the reason. The notice must be accepted by the provider before personal data is detached and the application record is removed.
- `REJECTED`: expires under the same 30-day policy; the expiry message includes the previous sanitized rejection reason.
- `COMPLETED`: retained as a permanent contract-like record.

Before deploying this version, rerun `pnpm run migrate:seller-application-unique-applicant`. The idempotent migration backfills legacy activity/status timestamps, marks old privileged re-application outbox records for the unified finalizer, and creates the queue, reviewer and audit query indexes.

Private documents are deleted through the durable cleanup outbox. The application record is removed only after all queued file deletions succeed. Failed delivery or file cleanup leaves the record for retry/operational recovery; it is not silently discarded. Expiry workers use compare-and-set conditions so a concurrent meaningful update is not overwritten.

## Operations: review queue, reviewer performance, audit history and alerts

The full operations endpoints require DEVELOPER or ADMIN with HIGH_ACCESS/OWNER; route-level throttling and service-level role checks both apply.

- `GET /users/admin/seller-applications/queue`: work queue for `PENDING_REVIEW` and `IN_REVIEW`, with filters for status, reviewer, unassigned work, overdue work, business type, submitted date range and applicant search. Results are ordered oldest status transition first and include waiting age/SLA state. Queue access is written to the sensitive-access audit collection.
- `GET /users/admin/seller-applications/reviewers`: list ACTIVE DEVELOPER and ADMIN HIGH_ACCESS/OWNER accounts eligible for assignment.
- `POST /users/admin/seller-applications/:applicationId/assign`: assign to a specific eligible reviewer. Eligible targets are DEVELOPER or ADMIN with HIGH_ACCESS/OWNER. Compare-and-set on the application version prevents two concurrent assignments from silently overwriting one another. Reassignment of work owned by another reviewer is restricted to DEVELOPER. For an `IN_REVIEW` application, only its assigned reviewer or a DEVELOPER can review documents or make the application decision.
- Existing `POST /users/admin/seller-applications/:applicationId/review` remains the self-assignment operation.
- `GET /users/admin/seller-applications/reviewer-performance`: counts assignments, application decisions, individual document reviews, approvals, rejections and change requests in a date range; average duration is calculated only where assignment and decision events belong to the same reviewer. The report rejects ranges older than the 30-day retention window to avoid presenting incomplete historical totals.
- `GET /users/admin/seller-applications/:applicationId/history`: paginated (limit/offset) application audit events plus document/application sensitive-access records and notification/file-cleanup outbox states; successful notifications record whether email or SMS was used. Audit output redacts PII-like values and never returns document bytes or storage keys.
- `GET /users/admin/seller-applications/alerts`: stale-work alerts. Defaults are 24 hours without meaningful activity in `PENDING_REVIEW`, 48 hours in `IN_REVIEW`, and 72 hours in `CHANGES_REQUESTED`; thresholds can be overridden in hours (1–720). It also reports failed or stale-processing notification and private-document cleanup jobs, which continue retrying with capped exponential backoff. The endpoint is pull-based for the operations dashboard; it does not send unsolicited admin email/SMS alerts.

Reviewer assignment and decision events are retained in the application audit trail. Rejection and applicant cancellation no longer overwrite earlier operational audit events; personal profile data and document references are still cleared according to the existing privacy policy. The 30-day retention worker eventually removes non-`COMPLETED` application records, so reports are operational reports over retained records, not an indefinite legal archive. `COMPLETED` records remain the contract-like source of truth.

## Applicant cancellation and application history

The applicant can cancel their own application through `DELETE /users/me/seller-applications/:applicationId`; the endpoint is authenticated, ownership-scoped, limited to USER/CUSTOMER, and throttled to two requests per minute. A DRAFT is hard-deleted after its private encrypted files (if any) have been removed through the durable cleanup worker. After submission, cancellation clears the profile, verified contact, document references, decision data, and pending notification events; it appends a minimal `CANCELLED_BY_APPLICANT` event while preserving earlier redacted operational audit events, and queues encrypted-file deletion through the durable cleanup outbox. Administrators can see that history in the regular application list, without the applicant's submitted PII or document contents. The applicant cannot cancel a `REJECTED` or `COMPLETED` application. Once retention cleanup is queued, further applicant mutations are blocked so a concurrent edit cannot be lost while the expiry notice is being delivered.

Uploads, submission and cancellation use shared Redis locks where needed; MongoDB status compare-and-set prevents cancellation from overwriting a concurrent administrative decision. Seller activation remains disabled pending the official User Gateway. The cancellation route never accepts an applicant ID from the request body; it always uses the authenticated subject.

## One active application per applicant

An applicant may retain multiple historical records, but at most one record may have `isCurrent=true`. Cancelled submitted applications set `isCurrent=false`, remain visible to administrators, and no longer block a new draft. A DRAFT is physically deleted. REJECTED records continue to block a new application until the existing privileged release/30-day retention workflow has completed and the record is deleted. Other existing terminal statuses keep their current blocking behavior.

The unique MongoDB index is named `uniq_seller_application_per_applicant` and is now a partial unique index on records with `isCurrent=true`. Before deploying this version to an existing database, run:

```bash
MONGO_URI="..." pnpm run migrate:seller-application-unique-applicant
```

The migration reports duplicate active applicant groups and aborts without deleting or merging data. Existing records are marked current; resolve any duplicate groups deliberately, then rerun the migration. Rejection clears the applicant profile, verified contact, and document references while retaining the redacted operational audit trail and decision reason until the notice/retention workflow completes; encrypted document files are deleted from private storage.


## Dedicated lifecycle security audit

Seller Application has a dedicated `seller_application_lifecycle_audit` MongoDB collection and middleware; these records are not Pino request-log entries. The middleware records route template, actor/role when authenticated, outcome, HTTP status, duration, application/document identifiers, and the server-generated request correlation ID. It never stores request bodies, query strings, OTPs, credentials, file bytes, or raw unmatched URL paths.

The signed audit collection distinguishes `PRE_COMMIT_INTENT` from `HTTP_OUTCOME`. A pre-commit row always has outcome `ATTEMPTED` and is evidence of an attempt only, never proof of a committed mutation. The authoritative commit evidence is the embedded application audit entry and versioned Domain Event Outbox item, persisted atomically with the state change by MongoDB save/CAS. A server-generated correlation ID is propagated through the request with AsyncLocalStorage and shared by the signed intent and new outbox records. If the pre-commit audit sink is unavailable, the operation fails closed with HTTP 503. The middleware records the final HTTP outcome after response completion; this describes the request result, not an independent database commit.

Every dedicated audit event is signed with HMAC-SHA256. Configure a separate `SELLER_APPLICATION_AUDIT_HMAC_KEY` (at least 32 characters) in every production API replica; it must not reuse `JWT_SECRET`. The service exposes integrity verification for stored records. Mongoose marks audit fields immutable and the application service only exposes append operations, but database administrators can bypass Mongoose: production MongoDB credentials should therefore grant the API insert/find permissions on `seller_application_lifecycle_audit` and deny update/remove permissions. Protect and back up the HMAC key independently, and restrict audit-history access to DEVELOPER or ADMIN HIGH_ACCESS/OWNER.


## Domain Event outbox delivery and retention guarantees

- A business-state mutation and its Domain Event Outbox entries are persisted by the same MongoDB document save or compare-and-set update. The embedded outbox is the durable commit record; publishing is asynchronous and must not be performed before that commit.
- Domain Event delivery is **at-least-once**, not exactly-once. A process can publish an event and crash before writing `PUBLISHED`; the lease is then reclaimed and the same stable `eventId` is delivered again.
- Every consumer must implement an inbox/idempotency guard keyed by `eventId`. Persist the processed `eventId` with a unique index, and commit that inbox insert and the consumer's local side effect in one transaction (or use an equivalent idempotent operation). A consumer must acknowledge/complete handling only after its idempotency record and side effect are durable. Never deduplicate by payload, timestamp, or event name.
- Worker claims use an atomic MongoDB compare-and-set and a per-claim fencing token. Only the worker holding the current token may mark an event `PUBLISHED` or schedule its retry. A stale `PROCESSING` lease is eligible for recovery after two minutes.
- Transient publication failures use capped exponential backoff (30 seconds initially, capped at one hour) and at most 12 failed attempts. `FAILED` is terminal for automatic dispatch and requires explicit operational remediation; it is **not** equivalent to `PUBLISHED`.
- Retention finalization may delete an application only when every Domain Event is `PUBLISHED` (or there are no Domain Events), every private-file cleanup item is `DELIVERED`, and the applicable notification has been delivered. `PENDING`, `PROCESSING`, and `FAILED` Domain Events all block deletion. The final conditional delete repeats these guards to close the read/delete race.


## Domain Event failure operations and controlled replay

- `GET /users/admin/seller-applications/alerts` includes terminal `FAILED` Domain Events and stale `PROCESSING` leases alongside notification and document-cleanup failures. Event alert items expose only stable IDs, allowlisted error codes, counters, timestamps and a bounded attempt history; event payloads, profile/contact fields and raw exception messages are never returned.
- Each automatic or manual delivery attempt appends a compact history row (`attempt`, `kind`, `actorId`, `outcome`, `errorCode`, `at`). Lease recovery also records `LEASE_EXPIRED_RECOVERED` or `MANUAL_REPLAY_LEASE_EXPIRED`. Only the latest 50 rows are retained per event. Error codes are normalized; raw provider/exception text is not persisted in this history.
- `POST /users/admin/seller-applications/:applicationId/events/:eventId/replay` performs a one-shot replay only for a terminal `FAILED` event. MongoDB atomically changes that exact event from `FAILED` to `PROCESSING` and assigns a fresh fencing token. Concurrent requests cannot both claim it. The original `eventId` is preserved and the replay is attributed to the authenticated operator.
- A successful replay becomes `PUBLISHED`; a failed replay returns to `FAILED` with a sanitized error code and history entry. Manual replay does not reset the automatic retry counter or silently requeue the event. A further replay requires a new explicit operator action. Manual replay claims use a distinct `claimKind` and a ten-minute lease; the automatic dispatcher cannot reclaim that claim under its normal two-minute stale-worker threshold, but can recover it after the longer lease expires.
- Domain Event dispatch and replay use MongoDB as their coordination/persistence authority and do not acquire Redis locks. A Redis outage therefore does not prevent outbox delivery. During a MongoDB outage, the dispatcher cannot durably claim or acknowledge an event and resumes on a later scheduler pass after MongoDB reconnects. If publication succeeded but the MongoDB acknowledgement was lost, lease recovery may redeliver the same `eventId`; consumer Inbox deduplication remains mandatory.
- Delivery remains at-least-once, not exactly-once. Consumers must atomically persist a unique Inbox key for `eventId` and their local side effect.
