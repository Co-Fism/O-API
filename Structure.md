<h1 align="center">O-API</h1>
<h2 align="center">Documentation snapshot: main / proposed v0.30.0 milestone</h2>

> **TESTING / EXPERIMENTAL ONLY — NOT RECOMMENDED FOR REAL-WORLD OR PRODUCTION USE.** The repository package version remains `v0.26.17`; `v0.30.0` is proposed and has not been released. The directory tree below is a high-level architectural snapshot, not an exhaustive generated file listing.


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

## Current module map (main branch)

The tree above is a partial high-level snapshot and predates several recently integrated systems. The current application also includes the following major module areas:

- Address
- Auth
- Enterprise Product System
- Seller Application
- Cart
- Notification
- Order
- Payment
- Product (including category functionality)
- Reviews
- Support
- User
- Wallet
- Monitoring Intelligence (integrated with shared monitoring infrastructure)

Cross-cutting services live under src/Shared, including authentication composition, configuration, decorators, domain utilities, exception filters, guards, interceptors, ports, Redis, security, storage, monitoring/evidence handling, utilities, and validators.

### Recent structural additions

- Authentication and user credential flows are separated between the Auth and User modules.
- Notification infrastructure includes a generic SMTP provider; SMS remains mock-backed.
- Redis-backed OTP requests and login challenges support isolated, expiring authentication state.
- Shared security/session infrastructure supports revocation of active sessions and outstanding challenges.
- Swagger groups Auth and User operations into focused sections.
- Enterprise Product and Seller Application workflows are integrated into the application composition and exercised by dedicated integration/security test suites.
- Seller Application uses business-profile-specific document policies, malware scanning, private encrypted persistence, document review states, and bounded access auditing.
- Monitoring Intelligence adds bounded evidence/log processing and integrates with distributed monitoring; Redis Streams, fencing-aware coordination, hash-chain evidence, and recovery tests support the monitoring pipeline.

The detailed experimental-system boundaries and known limitations are documented in [Experimental Systems](Docs/EXPERIMENTAL-SYSTEMS.md).

See the individual documents in Docs/ and the migration notes in docs/migrations/ for behavior and deployment details.
