# Experimental Systems and Operational Boundaries

> **Development and testing only.** The existence of security controls, fault-injection tests, LocalStack coverage, or successful CI does not constitute production readiness, independent security certification, or approval to process real customer data.

This document records the current engineering scope of the main branch. It distinguishes implemented foundations from environment-specific acceptance that remains outstanding.

## 1. Enterprise Product System

The Enterprise Product System is integrated into application composition and has dedicated integration coverage for enterprise master-product behavior. Its module boundary and tests do not imply that every business workflow has been independently validated for production use.

## 2. Seller Application

The Seller Application provides a domain-driven onboarding and verification workflow with business-type-specific profile/document policies, contact verification, reviewer decisions, malware scanning, private encrypted document storage, lifecycle audit evidence, upload admission controls, and recovery-oriented operations. Sensitive document access and lifecycle events use bounded evidence rather than storing request bodies, file bytes, credentials, or OTP values in audit records.

## 3. Monitoring Intelligence and monitoring evidence

Monitoring Intelligence is integrated with the distributed monitoring infrastructure. It reads bounded categorized log evidence, groups using route metadata, redacts identifiers, and can optionally pass bounded aggregates to an external AI provider. Local analysis remains available when the optional provider is disabled or fails. Production AI-provider configuration requires HTTPS.

The monitoring pipeline includes Redis Streams coordination, ordered sequence assignment, fencing-aware write checks, SHA-256 hash-chain evidence, JSONL projections, and rebuild/recovery coverage.

**Integrity limitation:** hash chains provide tamper evidence when checked against a trusted chain head; fencing-aware checks reduce stale-writer risk. A file-backed implementation cannot atomically reject a stale fencing token between validation and a later filesystem write. These controls are not an absolute split-brain guarantee or legal certification.

## 4. Shared EventAudit

src/Shared/EventAudit is an independent shared capability. Its responsibilities include:

- Validated, versioned event envelopes and schema compatibility rules.
- Transactional MongoDB outbox persistence and bounded dispatch.
- Redis Streams transport with at-least-once delivery semantics.
- Transactional inbox receipts, consumer idempotency, and identity-conflict detection.
- Fenced leases, bounded retry/backoff, terminal failure disposition, and poison-event isolation.
- Explicitly authorized and audited replay/recovery operations.
- Append-only audit evidence, normalized error classification, reliability signals, checkpoint outbox/delivery, and recovery verification.
- Fault-injection coverage for persistence, Redis, concurrency, replay, checkpoint, and AWS composition failure paths.

**Delivery guarantee:** the system provides at-least-once delivery with idempotent processing controls. It does not claim exactly-once transport.

**Integration boundary:** shared infrastructure and root composition are present, but business-consumer migration/cutover is separately controlled. Do not assume every business module is already publishing or consuming through the shared pipeline. Worker activation and consumer wiring must remain explicit.

## 5. Shared AWS platform

src/Shared/Aws provides infrastructure facades for KMS signing and envelope encryption, S3 object operations with integrity checks, bounded multipart transfer, and tenant-scoped STS credential resolution. IAM policy and CloudFormation templates define a reviewed deployment baseline. EventAudit-specific AWS adapters live at the composition boundary rather than making the generic AWS module depend on audit policy.

LocalStack tests validate local integration behavior; they do not prove real-account permissions, deployed key/bucket posture, workload identity, immutable retention, cross-region replication, or disaster recovery.

## 6. Current non-goals and operational gates

The following are not authorized or implied by this branch's automated test results:

- Connecting to or provisioning a real AWS account.
- Creating or modifying real KMS keys, S3 buckets, IAM roles, Object Lock retention, or replication resources.
- Enabling production checkpoint anchoring or declaring external checkpoint admission complete.
- Deploying to production or switching business consumers to the shared EventAudit pipeline.
- Declaring production readiness, independent security certification, or regional disaster-recovery readiness.

Before any such step, require explicit approval, least-privilege identity review, account/region verification, non-executing infrastructure change-set review, data-retention/legal review, runbooks and alerting, recovery exercises, and environment-specific acceptance evidence.

## 7. Version status

Package metadata is currently `v0.26.18` (unreleased development version). This version update does not create a Git tag or GitHub Release. O-API remains an active development project; implemented foundations and passing tests do not establish production readiness.
