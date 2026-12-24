# O-API — Modular Commerce Backend & SaaS Platform Foundations

> **Development status: active development · v0.32.0 development snapshot.** O-API is an evolving backend project, not a finished hosted SaaS product and not approved for production workloads. Module maturity differs; passing CI or local integration tests is not production certification.

<div align="center">
  
[![My Skills](https://skillicons.dev/icons?i=ts,nodejs,express,nestjs,mongodb,docker,redis,githubactions,aws,sentry&theme=dark)](https://skillicons.dev)
  
![Version](https://img.shields.io/badge/version-v0.32.0--dev-orange?style=for-the-badge)
![NestJS](https://img.shields.io/badge/NestJS-TypeScript-red?style=for-the-badge&logo=nestjs)
![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose-green?style=for-the-badge&logo=mongodb)
![Redis](https://img.shields.io/badge/Redis-Capacity%20%26%20Streams-red?style=for-the-badge&logo=redis)
![AWS](https://img.shields.io/badge/AWS-KMS%20%7C%20S3%20%7C%20STS-orange?style=for-the-badge&logo=amazonaws)
![Docker](https://img.shields.io/badge/Docker-Local%20Development-blue?style=for-the-badge&logo=docker)

[![CI](https://github.com/Co-Fism/O-API/actions/workflows/ci.yml/badge.svg)](https://github.com/Co-Fism/O-API/actions/workflows/ci.yml)

</div>

O-API began as an e-commerce REST API and is evolving into a **modular commerce backend with shared platform capabilities**. Its direction is to support multiple product and seller workflows on a common foundation: explicit domain boundaries, controlled concurrent work, security and audit infrastructure, observability, and an isolated AWS integration layer.

O-API is a **NestJS modular monolith today**, not a set of independently deployed microservices. Two major business capabilities have been added to the application: **Seller Application** and **Enterprise Product System (EPS)**.

## Planned platform capability — PCC (Platform Control Center)

**PCC (Platform Control Center)** is O-API's administrative governance and configuration standard. It is intended for platform administrators, tenant/site administrators, and authorized developers or technical operators. Support personnel, customers/buyers, and general end users use their own dedicated interfaces; they are not direct PCC management users by default.

Every O-API module has its own specialized PCC and dedicated Gateway as mandatory parts of that module. The PCC governs only supported policies/configuration for capabilities the module can actually execute and is directly integrated with its owner module. The module Gateway is the required external entry point for other modules consuming either domain or PCC capabilities. PCC does **not** take ownership of domain execution: the owning module remains responsible for its invariants and operations.

PCC has three cumulative levels:

- **NPCC — Normal:** foundational control-plane and governance capabilities.
- **BPCC — Better:** expanded and more granular governance, automation, and operational controls; includes NPCC.
- **EPCC — Enterprise:** advanced enterprise governance, assurance, and high-impact operational controls; includes BPCC and NPCC.

The mandatory security baseline applies to every level and cannot be disabled or reserved for a paid tier. These documents define the intended standard and capability boundaries; they do not claim that the complete PCC module, control panel, policy engine, or all integrations are implemented or production-ready.

- [PCC standard overview](src/Modules/PlatformControlCenter/PCC.md)
- [NPCC — Normal level](src/Modules/PlatformControlCenter/NPCC.md)
- [BPCC — Better level](src/Modules/PlatformControlCenter/BPCC.md)
- [EPCC — Enterprise level](src/Modules/PlatformControlCenter/EPCC.md)
- [PCC Architecture & Governance Model](src/Modules/PlatformControlCenter/PCC-Architecture-and-Governance-Model.md)
- [PCC Implementation Roadmap](src/Modules/PlatformControlCenter/PCC-Implementation-Roadmap.md)
- [PCC Capability Catalogue](src/Modules/PlatformControlCenter/PCC-Roadmap.md)
- [Module Gateway & Integration Architecture](docs/architecture/module-gateway-and-integration-architecture.md)

## Module Gateways, O-MMG and O-GMCPDE

Every module's PCC and Gateway belong to that same module. Its PCC governs only capabilities the module can execute, and its Gateway is the required external entry point for other modules consuming either domain operations or authorized PCC operations. Internal PCC-to-own-module integration uses explicit internal contracts rather than calling its own external Gateway.

- **O-MMG — Module Management Gateway:** manages module registration, lifecycle, compatibility, dependencies and controlled adoption/transfer. It is not a universal request router.
- **O-GMCPDE — Gateway for Managing Chained-Parallel Dependent Events:** coordinates multi-module operations that require chained or parallel approvals and verified dependent outcomes. It calls each participant through that participant's Gateway; each module retains its own decision and execution authority.

See [Module Gateway & Integration Architecture](docs/architecture/module-gateway-and-integration-architecture.md) for the full design. These are architectural targets, not claims that all module Gateways, PCCs, O-MMG or O-GMCPDE are already implemented.

## Planned backend standards and package composition

O-API's future product model is based on five independently selectable backend standards: **PCC** (Platform Control Center), **SA** (Seller Apps), **O-AI** (optional dedicated AI), **O-BOTS** (Bots), and **MP** (Master Product). PCC, SA, O-BOTS, and MP are intended to have **N (Normal), B (Better), and E (Enterprise)** levels. O-AI is optional and uses **NO-AI**, **BO-AI**, and **EO-AI** for its enabled levels, plus **DO-AI** when AI is disabled.

Customers are intended to compose a hybrid package by selecting a level independently for each standard (for example: `BPCC + ESA + DO-AI + BO-BOTS + NMP`). Standard level, feature entitlement, and runtime configuration are separate decisions. Mandatory platform security applies to every package and cannot be disabled or reserved for a paid tier.

**Status: future product/architecture direction only.** The package catalog, entitlement enforcement, billing integration, and all five standards at every level are not claimed to be implemented or commercially available. See [O-API Backend Standards & Package Composition](docs/architecture/o-api-backend-standards.md) for the intended model and boundaries.

## The two major business capabilities

### Seller Application

Relocated to the independent `SellerApplication` module. It is intentionally dormant and is not registered in `AppModule` until the official User Gateway contract is implemented. Its activation path fails closed while that Gateway is unavailable:

- Applicant-owned drafts, application history, contact OTP verification, and controlled activation.
- Business-type-specific profile validation and required-document policies.
- Image normalization, PDF handling, and malware scanning through an injected ClamAV adapter. Scanner failures or indeterminate results fail closed.
- Private document storage using AES-256-GCM outside the public asset directory.
- Role-aware review, reviewer assignment, document-level decisions, retention, cancellation, and re-application rules.
- Durable notification and encrypted-document cleanup outboxes with bounded retries and recovery.
- Dedicated lifecycle and sensitive-document access audit evidence.

Domain, integration, security, and recovery test suites are maintained for this capability. Post-separation CI verification passed on code SHA `5322f18167944f29fab1ad1db0d4e2483561a017` (Full CI run [51581963719](https://github.com/Co-Fism/O-API/actions/runs/51581963719)); the live HTTP E2E and dependency-connectivity step completed successfully. Persistent storage, stable encryption/audit keys, MongoDB privileges, and real notification providers still require environment-specific operational configuration. The dedicated PCC policy boundary is `PCCSellerApplication`.

Details: [Seller Application](src/Modules/SellerApplication/README.md).

### Enterprise Product System (EPS)

Registered in the root NestJS application. Its current executable composition includes:

- **MasterProduct** — canonical product identity, identifiers, tags, status, and catalog management.
- **Seller** — storefront profiles, owner-scoped management, public listing, verification/status controls, and seller tags.

The architecture separates canonical product identity from seller-owned offers. Seller identity/security remains in User; storefront data belongs to EPS.

**Implementation boundary:** ProductSubmission, ProductMatching, ProductApproval, ProductAttributes, ProductContent, and SellerProduct are documented bounded contexts, but are not all complete/wired business workflows in the current application. The legacy Product module remains active because Cart, Order, Reviews, and existing flows still depend on it. EPS is not yet a full replacement of the legacy catalog.

Details: [Enterprise Product System](src/Modules/EnterpriseProductSystem/README.md).

## Shared platform capabilities

### AWS — a major infrastructure focus

The independent `src/Shared/Aws` module keeps AWS SDK clients and provider-specific operations behind shared service facades. Implemented code includes:

- **AWS KMS:** asymmetric signing/verification, public-key metadata, symmetric encryption/decryption, and data-key generation for envelope-encryption workflows.
- **Amazon S3:** object reads/writes, checksum and integrity validation, version/retention inspection, conditional writes, and bounded multipart upload.
- **AWS STS:** tenant-tagged short-lived role credentials, bounded concurrent AssumeRole operations, coalesced refreshes, and bounded credential caching.
- **Tenant object-storage factory:** fixed bucket and tenant-prefixed object keys, with identity supplied by a trusted host authentication context rather than request-controlled tenant IDs.
- **Infrastructure baselines:** IAM policy templates and CloudFormation templates for separated roles, private versioned storage, KMS, Object Lock, and optional cross-region recovery.

The generic AWS module is independent of EventAudit. The separate `SharedAuditAwsCompositionModule` composes KMS signing and S3 checkpoint adapters for EventAudit. In the root application this composition is opt-in through `AUDIT_AWS_ENABLED=true`; it is not silently enabled by default.

**AWS status:** AWS-facing code and LocalStack tests do not mean a real AWS account has been provisioned. No real KMS keys, S3 buckets, IAM roles, Object Lock retention, or cross-region replicas are claimed as deployed. Real-account acceptance, billing review, least-privilege identity validation, recovery exercises, and deployment require separate approval. See [Shared AWS Platform](docs/shared-aws-platform.md) and [AWS Operational Acceptance](docs/aws-operational-acceptance.md).

### Shared EventAudit

The shared event/audit foundation includes versioned contracts, MongoDB transactional persistence, Redis Streams transport, outbox/inbox processing, idempotency controls, fenced leases, bounded retry, terminal failure handling, authorized replay, append-only audit evidence, and AWS-backed checkpoint adapters.

Delivery is **at-least-once**, not exactly-once. Shared infrastructure is available in application composition, but business-consumer migration is not complete: Seller Application still has its own embedded domain-event/notification outboxes, and no blanket claim is made that every business module publishes or consumes through Shared EventAudit. Worker activation and consumer cutover remain explicit operational steps.

See [Shared EventAudit Architecture](docs/architecture/shared-event-audit-infrastructure.md).

### Monitoring Intelligence

The `Bots/MI` module provides bounded log-evidence analysis and optional external AI-provider integration. It is backed by shared monitoring infrastructure, structured request context, and tamper-evident monitoring evidence. Local analysis remains available when the optional provider is disabled or fails.

See [Monitoring Intelligence](docs/monitoring-intelligence.md).

## Concurrent requests and measured performance

O-API has **targeted concurrency and overload controls**:

- Global NestJS HTTP throttling is configured with three windows: 10 requests/second, 100/minute, and 1,000/hour. Some routes add stricter limits.
- `RedisCapacityLimiter` implements a fail-closed, cross-replica semaphore using atomic Redis Lua reservations, token-owned leases, renewal, and safe lease-loss detection.
- Capacity admission is applied to selected expensive operations, including seller-document upload/scanning. It is not a universal semaphore around every HTTP request.
- ClamAV scanning has bounded concurrency (default 2), bounded payload/response sizes, backpressure-aware streaming, and an operation timeout.
- Shared event processing uses bounded claims/concurrency, leases, and retry policies.

These controls help prevent selected workloads from growing without bound and make overload behavior explicit. They do **not** prove that every endpoint is optimized for arbitrary concurrency or that a production throughput/SLO target has been met.

### Existing local read-path benchmark

A recorded local Docker test against `GET /products?limit=20` and `GET /categories` reported:

| Concurrent workers | Successful throughput | P95 latency |
|---:|---:|---:|
| 2 | 144.03 RPS | 23.43 ms |
| 5 | 217.79 RPS | 38.58 ms |
| 8 | 240.07 RPS | 53.55 ms |
| 12 | 245.24 RPS | 82.76 ms |
| 16 | 237.83 RPS | 101.54 ms |
| 24 | 254.63 RPS | 136.11 ms |

The run used a local-only test mode with the throttler bypass explicitly enabled. It is a historical measurement of two read routes in one local environment—not a production benchmark, write-path result, horizontal-scaling proof, capacity commitment, or SLO. Throughput gains flatten while tail latency rises at higher concurrency. Read [the load-test guide](docs/monitoring-api-load-test.md) before running any test.

## Architecture and technology

- **Application:** NestJS, TypeScript, modular composition.
- **Domain design:** DDD-oriented domain/application/infrastructure boundaries in newer modules.
- **Persistence:** MongoDB with Mongoose.
- **Coordination and temporary state:** Redis and Redis Streams.
- **Security:** OTP authentication, JWT, role/level authorization, request validation, bounded sensitive-operation audit.
- **Real-time:** Socket.IO / WebSocket for Support.
- **Observability:** Pino structured logs, request/trace IDs, Sentry integration, monitoring and load-test tooling.
- **Cloud infrastructure:** AWS SDK v3 behind shared KMS/S3/STS facades; LocalStack for local integration tests.
- **Local environment:** Docker Compose.

## What O-API is not yet

Do not represent the current codebase as a finished hosted SaaS platform with tenant self-service, billing, subscription plans, metering, and a complete tenant control plane; a set of independently deployed microservices; a fully migrated EPS catalog; a platform where every business consumer has completed Shared EventAudit migration; a production AWS deployment; or a platform with a universal high-concurrency guarantee.

O-API is an active engineering project. Its value is the growing set of reusable backend and infrastructure foundations. Completing the remaining product workflows, tenant lifecycle, operational acceptance, and production validation is still work in progress.

## Getting started

### Requirements

- Node.js compatible with the repository TypeScript toolchain.
- pnpm 10.16.0 (`packageManager` is pinned in package.json).
- Docker Engine and Docker Compose (recommended).

### Docker Compose

```bash
git clone https://github.com/Co-Fism/O-API.git
cd O-API
cp .env.example .env
```

Set strong, unique local values for `JWT_SECRET` and `OTP_HASH_SECRET`. Configure MongoDB and Redis service hostnames as shown in `.env.example`. Never commit `.env`.

```bash
docker compose up -d --build
```

- API: http://localhost:3000
- Swagger UI: http://localhost:3000/api

Seller Application document uploads additionally require a persistent private document directory, a stable `PRIVATE_SELLER_DOCUMENT_KEY`, and a healthy ClamAV service. See its [operational README](src/Modules/SellerApplication/README.md).

### Local development

```bash
pnpm install
docker compose up -d mongodb redis
pnpm dev
```

Build with `pnpm build`. Do not point integration tests at developer or production databases; use the isolated test services configured by the test scripts/CI workflow.

## Useful test commands

```bash
pnpm run build
pnpm run test:enterprise-product
pnpm run test:seller-application
pnpm run test:seller-application-e2e
pnpm run test:capacity-control
pnpm run test:monitoring-reliability
pnpm run test:monitoring-intelligence
pnpm run test:api-load
pnpm run test:shared-aws-infrastructure
pnpm run test:shared-aws-localstack
pnpm run test:shared-event-audit
pnpm run test:shared-event-audit-aws-e2e
pnpm run test:shared-event-audit-aws-matrix
```

Use only scripts present in `package.json`. Some integration tests require Docker-backed MongoDB replica sets, Redis, or LocalStack. LocalStack is an emulator, not real AWS acceptance.

## Documentation

- [Architecture and repository map](Structure.md)
- [Backend standards and package composition](docs/architecture/o-api-backend-standards.md)
- [Module Gateway & Integration Architecture](docs/architecture/module-gateway-and-integration-architecture.md)
- [SaaS direction and implementation boundaries](docs/saas-platform-overview.md)
- [Seller Application](src/Modules/SellerApplication/README.md)
- [Enterprise Product System](src/Modules/EnterpriseProductSystem/README.md)
- [Shared AWS Platform](docs/shared-aws-platform.md)
- [AWS deployment and operational acceptance](docs/aws-operational-acceptance.md)
- [Shared EventAudit architecture](docs/architecture/shared-event-audit-infrastructure.md)
- [Monitoring Intelligence](docs/monitoring-intelligence.md)
- [Staged API load test](docs/monitoring-api-load-test.md)
- [Authentication](Docs/AUTHENTICATION.md)
- [Authorization](Docs/AUTHORIZATION.md)
- [Error handling](Docs/ErrorHandelling.md)
- [Support WebSocket guide](Docs/Use-Web-Socket-(Support-module).md)
- [Experimental systems and operational boundaries](Docs/EXPERIMENTAL-SYSTEMS.md)

## Version

Package and Swagger metadata target **0.32.0** for this development snapshot. This is not, by itself, a Git tag, GitHub Release, or production-ready declaration.
