# O-API — Repository and Architecture Map

> **Snapshot:** `main` · package target `0.32.0` (development snapshot). O-API remains under active development and is not production-ready. This map reflects current composition, not a claim that every documented bounded context is implemented.

## Application composition

```
O-API
├── src/
│   ├── Modules/
│   │   ├── User/                        # identity, credentials, profile and User access integration
│   │   ├── SellerApplication/           # independent seller onboarding bounded context
│   │   │   ├── Domain/                  # application lifecycle and invariants
│   │   │   ├── Application/              # use cases, HTTP adapters and User Gateway port
│   │   │   ├── Infrastructure/          # persistence, private documents, scanning and audit
│   │   │   └── PCCSellerApplication/    # SellerApplication-owned policy boundary
│   │   ├── EnterpriseProductSystem/
│   │   │   ├── MasterProduct/           # implemented canonical catalog module
│   │   │   └── Seller/                  # implemented storefront module
│   │   ├── PlatformControlCenter/      # EPCC architecture document; implementation not started
│   │   │   └── EPCC.md                 # planned self-service control-plane architecture
│   │   ├── Bots/
│   │   │   └── MI/                     # Monitoring Intelligence
│   │   ├── Auth/
│   │   ├── Product/                    # legacy catalog still used by existing consumers
│   │   ├── Cart/
│   │   ├── Order/
│   │   ├── Payment/
│   │   ├── Reviews/
│   │   ├── Support/
│   │   ├── Notification/
│   │   ├── Address/
│   │   └── Wallet/
│   ├── Shared/
│   │   ├── Aws/                        # KMS, S3, multipart, STS and tenant storage facades
│   │   ├── Composition/                # opt-in AWS + EventAudit composition
│   │   ├── EventAudit/                 # shared event contracts, persistence, inbox/outbox, audit
│   │   ├── Events/                     # existing domain-event inbox integration
│   │   ├── Monitoring/                 # structured logs, request context, reliability evidence
│   │   ├── Redis/                      # Redis clients and cross-replica capacity leases
│   │   ├── Security/
│   │   ├── AuthShared.module.ts
│   │   ├── Configs/
│   │   ├── Decorators/
│   │   ├── Domain/
│   │   ├── Exceptions/
│   │   ├── Filters/
│   │   ├── Guards/
│   │   ├── Interceptors/
│   │   ├── Ports/
│   │   ├── Storage/
│   │   ├── Utils/
│   │   └── Validators/
│   ├── app.module.ts
│   ├── instrument.ts
│   └── main.ts
├── infra/
│   └── aws/
│       ├── cloudformation/
│       └── iam/
├── docs/
│   ├── architecture/
│   │   └── o-api-backend-standards.md # future standards, levels, and package composition
│   ├── migrations/
│   ├── shared-aws-platform.md
│   ├── aws-operational-acceptance.md
│   ├── monitoring-intelligence.md
│   └── monitoring-api-load-test.md
├── tests/
├── scripts/
├── Dockerfile
├── docker-compose.yml
├── package.json
├── package-lock.json
└── pnpm-lock.yaml
```

## What is actually wired

- `AppModule` imports `UserModule`, `EnterpriseProductSystemModule`, `MIModule`, the legacy commerce modules, monitoring, Redis, and the shared inbox module.
- `UserModule` does not register SellerApplication. The independent `SellerApplicationModule` is intentionally not imported by `AppModule` until its official User Gateway contract is implemented; activation remains disabled and fail-closed.
- `EnterpriseProductSystemModule` currently imports and exports `MasterProductModule` and `SellerModule`.
- EPS design folders for ProductSubmission, ProductMatching, ProductApproval, ProductAttributes, ProductContent, and SellerProduct are not all implemented/wired workflows.
- The legacy `ProductModule` remains in the application because Cart, Order, Reviews, and existing workflows still depend on it.
- `SharedEventInboxModule` is registered, but this does not automatically migrate every producer/consumer or start all background workers.
- `SharedAuditAwsCompositionModule` is loaded only when `AUDIT_AWS_ENABLED=true`; it is not the default application mode.

## Shared infrastructure boundaries

### AWS

`src/Shared/Aws` owns AWS SDK clients and exposes KMS, S3, multipart, STS credential, and tenant object-storage services. AWS-specific code is kept behind this boundary. IAM and CloudFormation templates live under `infra/aws`.

The generic AWS module is independent of EventAudit. `src/Shared/Composition` composes AWS KMS/S3 adapters with EventAudit when explicitly enabled. LocalStack tests do not establish real-account permissions, resource deployment, Object Lock enforcement, or regional recovery.

### EventAudit

`src/Shared/EventAudit` contains versioned event contracts, transactional outbox/inbox adapters, Redis Streams transport, idempotency and fencing controls, bounded retry/replay operations, append-only audit storage, checkpoint operations, and AWS adapters. Delivery is at-least-once, not exactly-once. Business consumer migration is separately gated.

### Concurrency and monitoring

- NestJS global HTTP throttling is configured with 10 requests/second, 100/minute, and 1,000/hour windows.
- `RedisCapacityLimiter` provides fail-closed, cross-replica capacity leases for selected operations; it is not a universal request semaphore.
- Seller document scanning has bounded concurrency and fail-closed behavior.
- Monitoring uses structured request context, Pino, Sentry integration, and bounded/tamper-evident evidence pipelines.

## Version and maturity

The package and Swagger target is `0.32.0` for this development snapshot. No release or Git tag is implied. O-API is a modular monolith under active development; it is not a complete tenant-aware SaaS control plane, independently deployed microservice suite, or production-certified deployment.

## Canonical documentation

- [O-API Backend Standards & Package Composition](docs/architecture/o-api-backend-standards.md) — future product model; not yet implemented
- [EPCC — Enhanced Platform Control Center](src/Modules/PlatformControlCenter/EPCC.md) — planned capability; architecture/scope definition in development
- [SaaS direction and boundaries](docs/saas-platform-overview.md)
- [Seller Application](src/Modules/SellerApplication/README.md)
- [Enterprise Product System](src/Modules/EnterpriseProductSystem/README.md)
- [Shared AWS platform](docs/shared-aws-platform.md)
- [AWS operational acceptance](docs/aws-operational-acceptance.md)
- [Shared EventAudit](docs/architecture/shared-event-audit-infrastructure.md)
- [Monitoring Intelligence](docs/monitoring-intelligence.md)
- [Load testing](docs/monitoring-api-load-test.md)
- [Experimental systems and operational boundaries](Docs/EXPERIMENTAL-SYSTEMS.md)
