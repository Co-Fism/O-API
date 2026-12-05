# O-API SaaS Platform and Concurrency Overview

> **Project status: active development / pre-release.** O-API is not a finished hosted SaaS product and is not approved for production workloads. This document describes implemented foundations and intended direction; it does not claim that every module, tenant workflow, or operational gate is complete.

## 1. What O-API is being built for

O-API is a modular backend foundation for e-commerce and future SaaS-style, multi-product systems. Its direction is to let multiple business capabilities share common infrastructure while keeping domain responsibilities separated.

The project uses NestJS and TypeScript with Domain-Driven Design and Clean Architecture boundaries. MongoDB is the primary durable application store; Redis is used for selected ephemeral state, coordination, streams, and capacity controls.

## 2. SaaS-relevant foundations

- **Modular business boundaries:** domain, application, and infrastructure responsibilities are separated so modules can evolve without making every feature depend directly on provider-specific infrastructure.
- **Shared infrastructure:** authentication/security, structured monitoring, event/audit capabilities, and AWS access are developed as reusable platform concerns.
- **Tenant-aware AWS primitives:** the shared AWS layer supports trusted tenant context, short-lived STS role credentials, and tenant-prefixed S3 access. This is a foundation for tenant isolation—not a complete tenant lifecycle, subscription, billing, or SaaS control plane.
- **Operational resilience:** bounded retries, fencing, idempotency controls, explicit recovery operations, and failure-oriented tests are used in selected shared workflows.

## 3. AWS is a major architectural focus

The independent `src/Shared/Aws` module places AWS SDK access behind shared facades. Current code capabilities include:

- **AWS KMS:** asymmetric signing/verification and symmetric encryption/envelope-encryption primitives.
- **Amazon S3:** checksum-verified object operations, conditional/idempotent writes, and bounded streaming multipart uploads.
- **AWS STS:** tenant-scoped, short-lived role credentials derived from trusted host authentication context, with bounded refresh/cache behavior.
- **IAM and CloudFormation:** reviewed baseline policies and templates for separated workload roles, private versioned S3 storage, KMS keys, Object Lock settings, and optional cross-region recovery configuration.
- **EventAudit composition:** AWS signing and S3 checkpoint adapters are composed at the shared infrastructure boundary without silently enabling real-account access or switching business consumers.

**Important distinction:** AWS integration code and LocalStack tests do not mean AWS resources have been deployed. No real account, KMS key, S3 bucket, IAM role, Object Lock retention, external checkpoint anchor, or cross-region replica is claimed as provisioned. Live AWS acceptance requires separate approval and the documented runbook.

See [Shared AWS platform](shared-aws-platform.md) and [AWS deployment and operational acceptance](aws-operational-acceptance.md).

## 4. Concurrent requests and background work

O-API includes several controls relevant to concurrent workloads:

- HTTP throttling to bound request rates.
- Redis-backed ephemeral state and coordination where required.
- Bounded capacity/admission controls for selected resource-intensive workflows, including seller-document upload admission.
- Shared EventAudit dispatch with bounded polling/concurrency, durable leases and fencing, capped retries, and idempotent Inbox receipts.
- Load-test tooling that reports successful RPS, throttle/error rates, status distribution, and P50/P95/P99 latency.

These controls are intended to make overload behavior explicit and reduce unbounded work. They do **not** prove that every route is optimized for arbitrary concurrency, that all business consumers use Shared EventAudit, or that horizontal scaling is already operationally validated.

### Recorded local read-path observation

The README records a local Docker GET-only benchmark against `/products?limit=20` and `/categories`:

| Concurrent workers | Throughput | P95 latency |
|---:|---:|---:|
| 24 | 254.63 RPS | 136.11 ms |

The run used the explicitly test-only throttler bypass in a local environment. Treat this as a historical measurement for those routes and that environment—not a production benchmark, capacity commitment, SLO, or write-path result. See [the load-test guide](monitoring-api-load-test.md).

## 5. What is not complete

The following must not be inferred from the current codebase:

- A fully operational multi-tenant SaaS control plane, tenant self-service lifecycle, plans, billing, metering, or subscription enforcement.
- Complete adoption of Shared EventAudit by every business producer and consumer.
- Production AWS provisioning, live IAM/KMS/S3 validation, external checkpoint acceptance, or regional disaster-recovery exercises.
- Production-grade SLOs, sustained soak/chaos evidence, operational alert ownership, and approved incident/recovery runbooks for every module.
- A blanket guarantee of high throughput or low latency under all request mixes.

## 6. Maturity statement

O-API is an actively developed engineering project with substantial modular backend, AWS, event/audit, security, and reliability foundations. Its value for SaaS is the reusable architecture and shared infrastructure direction—not a claim that a complete SaaS product is already finished or production-certified.

Before production use, each workload and tenant boundary needs its own security review, capacity/load testing, data lifecycle policy, operational runbooks, and environment-specific acceptance.
