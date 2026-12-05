# Experimental Systems and Operational Boundaries

> **O-API v0.32.0 — active development.** Implementation code, security controls, fault-injection tests, LocalStack coverage, or successful CI do not establish production readiness, independent security certification, or approval to process real customer data.

This document distinguishes implemented foundations, partially implemented product boundaries, and environment-specific acceptance that remains outstanding.

## 1. Enterprise Product System

EPS is registered in the root application. The current executable composition includes `MasterProductModule` and `SellerModule`.

- MasterProduct owns canonical product identity, tags, status, identifiers, and catalog management.
- Seller owns storefront/profile data, owner-scoped management, public listing, status/verification, and seller tags.
- ProductSubmission, ProductMatching, ProductApproval, ProductAttributes, ProductContent, and SellerProduct are documented bounded contexts, but are not all complete/wired application workflows.
- The legacy Product module remains active for existing Cart, Order, Reviews, and root application dependencies.

EPS is an additive architectural boundary, not a completed migration of the legacy catalog.

## 2. Seller Application

Seller Application is implemented inside `UserModule` as a workflow for promoting eligible USER/CUSTOMER accounts to SELLER after application, verification, review, and activation.

Implemented concerns include business-type-specific document policies, OTP contact verification, reviewer decisions/assignment, malware scanning through an injected port and ClamAV adapter, private AES-256-GCM document storage, sensitive-access and lifecycle audit, notification/document-cleanup outboxes, retention, cancellation, recovery, and bounded upload/scan admission.

Its outbox delivery is at-least-once. Provider acceptance followed by a timeout can still lead to duplicate notifications. Private storage depends on a stable key and persistent private volume; audit signing keys and MongoDB permissions require independent operational custody/review.

## 3. Monitoring Intelligence and monitoring evidence

Monitoring Intelligence is registered in the application. It analyzes bounded categorized log evidence, uses route metadata, redacts identifiers, and can optionally pass bounded aggregates to an external AI provider. Local analysis remains available when the optional provider is disabled or fails.

The monitoring pipeline includes Redis Streams coordination, ordered sequence assignment, fencing-aware write checks, SHA-256 hash-chain evidence, JSONL projections, and rebuild/recovery coverage.

**Integrity limitation:** hash chains provide tamper evidence when checked against a trusted chain head; fencing-aware checks reduce stale-writer risk. A file-backed implementation cannot atomically reject a stale fencing token between validation and a later filesystem write. These controls are not an absolute split-brain guarantee or legal certification.

## 4. Shared EventAudit

`src/Shared/EventAudit` is a shared infrastructure capability. It includes validated, versioned event envelopes, MongoDB transactional outbox/inbox persistence, Redis Streams transport, idempotency controls, fenced leases, bounded retry, terminal failure disposition, authorized replay/recovery, append-only audit evidence, reliability signals, checkpoint delivery/recovery, AWS composition adapters, and failure-oriented tests.

**Delivery guarantee:** at-least-once delivery with idempotent processing controls; not exactly-once transport.

**Integration boundary:** the shared inbox capability is registered in root composition, but business producer/consumer migration remains separately controlled. Seller Application retains its existing embedded outbox. Do not infer that all business modules publish or consume through Shared EventAudit. AWS checkpoint composition and its worker are opt-in through `AUDIT_AWS_ENABLED=true`.

## 5. Shared AWS platform

`src/Shared/Aws` provides AWS SDK facades for KMS signing/verification and encryption/data-key operations, S3 integrity-aware object operations and bounded multipart upload, and STS tenant-role credential resolution with a tenant object-storage factory. IAM and CloudFormation templates define a reviewed deployment baseline.

The generic AWS module is independent of EventAudit. Audit-specific KMS signing and S3 checkpoint adapters are composed in `src/Shared/Composition`.

LocalStack tests validate local integration behavior; they do not prove real-account permissions, deployed key/bucket posture, workload identity, Object Lock retention enforcement, cross-region replication, or disaster recovery. No real AWS deployment is claimed.

## 6. Concurrent workload controls

The root application configures global NestJS throttling at 10 requests/second, 100/minute, and 1,000/hour. Selected routes add stricter limits.

`RedisCapacityLimiter` provides fail-closed cross-replica capacity leases through atomic Redis operations. It is applied to selected resource-intensive operations, including seller-document upload/scanning; it is not a universal semaphore around every request. ClamAV scan concurrency is bounded and defaults to two.

The local GET-only load test is documented separately. Its results are not production capacity commitments or write-path evidence.

## 7. Current non-goals and operational gates

The following are not authorized or implied by automated test results:

- Connecting to or provisioning a real AWS account.
- Creating or modifying real KMS keys, S3 buckets, IAM roles, Object Lock retention, or replication resources.
- Enabling production checkpoint anchoring or declaring external checkpoint admission complete.
- Deploying to production or switching all business consumers to Shared EventAudit.
- Declaring complete implementation of all EPS bounded contexts or removal of the legacy Product module.
- Declaring a complete SaaS tenant control plane, subscription/billing, or metering capability.
- Declaring production readiness, independent security certification, or regional disaster-recovery readiness.

Before any such step, require explicit approval, least-privilege identity review, account/region verification, non-executing infrastructure change-set review, data-retention/legal review, runbooks and alerting, recovery exercises, and environment-specific acceptance evidence.

## 8. Version status

Package and Swagger metadata target `0.32.0` for this development snapshot. This update does not create a Git tag or GitHub Release. O-API remains under active development.
