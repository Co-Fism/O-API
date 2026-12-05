<h1 align="center">O-API</h1>
<h2 align="center">Architecture snapshot — main branch</h2>

> This tree is a partial historical layout, not a generated inventory. The module map below is the current high-level view. Package metadata is `v0.26.18` (unreleased development version); no Git tag or GitHub Release is implied. O-API remains under active development and is not production-ready.


<pre>
O-API/
├── .github/
│   └── workflows/
├── src/
│   ├── Modules/
│   │   ├── Address/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Mappers/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   └── Address.module.ts
│   │   │
│   │   ├── Auth/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Enums/
│   │   │   │   └── Repositories/
│   │   │   ├── Infrastructure/
│   │   │   │   └── Repositories/
│   │   │   └── Auth.module.ts
│   │   │
│   │   ├── Cart/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   ├── Mapper/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Events/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Mapper/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   └── Cart.module.ts
│   │   │
│   │   ├── Notification/
│   │   │   ├── Application/
│   │   │   │   ├── Handlers/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Enums/
│   │   │   │   └── Interfaces/
│   │   │   ├── Infrastructure/
│   │   │   │   └── Providers/
│   │   │   └── Notification.module.ts
│   │   │
│   │   ├── Order/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Enums/
│   │   │   │   ├── Events/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Mappers/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   └── Order.module.ts
│   │   │
│   │   ├── Payment/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Enums/
│   │   │   │   ├── Events/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Gateways/
│   │   │   │   ├── Mappers/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   └── Payment.module.ts
│   │   │
│   │   ├── Product/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   ├── Mappers/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Enums/
│   │   │   │   ├── Events/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Mappers/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   ├── Category.module.ts
│   │   │   └── Product.module.ts
│   │   │
│   │   ├── Reviews/
│   │   │   ├── Application/
│   │   │   │   ├── Controllers/
│   │   │   │   ├── Dtos/
│   │   │   │   ├── Mappers/
│   │   │   │   └── Services/
│   │   │   ├── Domain/
│   │   │   │   ├── Entities/
│   │   │   │   ├── Exceptions/
│   │   │   │   ├── Repositories/
│   │   │   │   └── ValueObjects/
│   │   │   ├── Infrastructure/
│   │   │   │   ├── Mappers/
│   │   │   │   ├── Repositories/
│   │   │   │   └── Schemas/
│   │   │   └── Review.module.ts
│   │   │
│   │   └── User/
│   │       ├── Application/
│   │       │   ├── Controllers/
│   │       │   ├── Dtos/
│   │       │   └── Services/
│   │       ├── Domain/
│   │       │   ├── Entities/
│   │       │   ├── Enums/
│   │       │   ├── Events/
│   │       │   ├── Exceptions/
│   │       │   ├── Repositories/
│   │       │   └── ValueObjects/
│   │       ├── Infrastructure/
│   │       │   ├── Mappers/
│   │       │   ├── Repositories/
│   │       │   └── Schemas/
│   │       └── User.module.ts
│   │
│   ├── Shared/
│   │   ├── Configs/
│   │   ├── Decorators/
│   │   ├── Domain/
│   │   ├── Exceptions/
│   │   ├── Filters/
│   │   ├── Guards/
│   │   ├── Interceptors/
│   │   ├── Ports/
│   │   ├── Redis/
│   │   ├── Storage/
│   │   ├── Utils/
│   │   └── Validators/
│   │
│   ├── app.module.ts
│   ├── instrument.ts
│   └── main.ts
│
├── .dockerignore
├── .editorconfig
├── .env.example
├── .gitignore
├── Dockerfile
├── LICENSE
├── README.md
├── Structure.md
├── docker-compose.yml
├── package.json
├── package-lock.json
├── pnpm-lock.yaml
└── tsconfig.json
</pre>

## Current module map (integration branch)

The tree above predates several substantial additions and should be treated only as a partial structural illustration. The current repository includes these principal areas:

- **Business modules:** Address, Auth, Cart, Enterprise Product System, Monitoring Intelligence, Notification, Order, Payment, Product, Reviews, Seller Application, Support, User, and Wallet.
- **Shared/AWS:** AWS client/configuration boundaries, KMS, S3 and multipart services, tenant STS credentials, IAM/CloudFormation assets, and guarded operational acceptance.
- **Shared/EventAudit:** contracts and schema registry; transactional outbox and dispatcher; Redis Streams publisher/consumer; MongoDB inbox; append-only audit persistence; checkpoint and reliability operations; recovery/replay controls; and AWS checkpoint/cryptographic adapters.
- **Shared/Operations:** composition modules, migration assessment and execution scripts, structured logging, security controls, Redis capacity/admission controls, and monitoring infrastructure.
- **Tests:** unit, integration, fault-injection, LocalStack, MongoDB/Redis-backed, and end-to-end suites. Some integration suites require explicitly configured test-only services and must not silently target developer or production databases.

## Architectural boundaries that matter

1. EventAudit owns transport-neutral event and audit contracts; it does not own business decisions or aggregate state.
2. Outbox/inbox delivery is at-least-once. Idempotency, fencing, bounded retry, and terminal failure handling are explicit; transport-level exactly-once delivery is not claimed.
3. Domain mutation and outbox append must share the required MongoDB transaction or atomic aggregate CAS boundary.
4. AWS is an infrastructure provider behind shared facades. Domain modules must not create SDK clients or accept caller-controlled role ARNs, tenant tags, buckets, or credentials.
5. LocalStack validation is not equivalent to real AWS operational acceptance. Real provisioning, KMS/S3 deployment, external checkpoint verification, cross-region recovery, and consumer cutover remain separate gates.
6. Shared EventAudit composition being present does not imply automatic worker activation or that all consumers have migrated.

## SaaS positioning and maturity

O-API is being developed as a modular backend foundation for SaaS-style and multi-product systems. AWS is a major shared infrastructure boundary (KMS, S3, STS, IAM/CloudFormation); the tenant-scoped storage adapter is not a substitute for a complete SaaS tenant lifecycle or billing system. Request throttling and selected bounded-admission controls exist, but no blanket high-concurrency or production-capacity guarantee is made. See [SaaS platform and concurrency overview](docs/saas-platform-overview.md).

## Canonical engineering documents

- [Shared EventAudit architecture](docs/architecture/shared-event-audit-infrastructure.md)
- [Shared EventAudit consumer integration](docs/architecture/shared-event-consumer-integration.md)
- [Shared AWS platform](docs/shared-aws-platform.md)
- [AWS deployment and operational acceptance](docs/aws-operational-acceptance.md)
- [Experimental systems and operational boundaries](Docs/EXPERIMENTAL-SYSTEMS.md)
- [Shared EventAudit migrations](docs/migrations/)

See the individual documents in Docs/ and the migration notes in docs/migrations/ for detailed behavior and controlled operational procedures.
