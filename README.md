# O-API — Modular SaaS-Oriented Backend

> [!WARNING]
> **ACTIVE DEVELOPMENT — NOT PRODUCTION-READY.** O-API is an evolving backend project and is not a finished, hosted SaaS product. Its modules and shared infrastructure are at different maturity levels; successful local tests or CI do not establish production readiness. Do not use it for real customer, payment, or production workloads.
>
> AWS integration code, CloudFormation baselines, and LocalStack tests are present, but no real AWS resources or production workload identity are provisioned by this repository. Real AWS deployment, KMS/S3 acceptance, external checkpoint verification, disaster-recovery exercises, and consumer cutover each require separate approval and evidence.

<h2 align="center">Development Snapshot · v0.26.18 (Unreleased)</h2>

<div align="center">

[![My Skills](https://skillicons.dev/icons?i=ts,nodejs,express,nestjs,mongodb,docker,redis,githubactions&theme=dark)](https://skillicons.dev)

![Mongoose](https://img.shields.io/badge/Mongoose-880000?style=for-the-badge&logo=mongoose&logoColor=white)
![JWT](https://img.shields.io/badge/JWT-black?style=for-the-badge&logo=JSON%20web%20tokens&logoColor=white)
![Bcrypt](https://img.shields.io/badge/Bcrypt-000000?style=for-the-badge&logo=letsencrypt&logoColor=white)
![Zod](https://img.shields.io/badge/Zod-3E67B1?style=for-the-badge&logo=zod&logoColor=white)

![DDD](https://img.shields.io/badge/Architecture-DDD-blue?style=for-the-badge)
![Clean Architecture](https://img.shields.io/badge/Architecture-Clean-brightgreen?style=for-the-badge)
![Swagger](https://img.shields.io/badge/Swagger-85EA2D?style=for-the-badge&logo=swagger&logoColor=black)
![WebSocket](https://img.shields.io/badge/WebSocket-Real--Time-blue?style=for-the-badge)

![CI](https://github.com/Co-Fism/O-API/actions/workflows/ci.yml/badge.svg)

</div>

**WebSocket Enabled | Real-Time Communication | Distributed Monitoring | Load-Test Engineering**

[![Version](https://img.shields.io/badge/version-v0.26.18--dev-orange?style=for-the-badge)](https://github.com/Co-Fism/O-API/tree/main)
[![Monitoring](https://img.shields.io/badge/Monitoring-Redis%20%2B%20Hash%20Chain-8A2BE2?style=for-the-badge)](docs/monitoring-api-load-test.md)
[![Load Testing](https://img.shields.io/badge/Load%20Testing-Staged%20%7C%20P95%20%7C%20P99-orange?style=for-the-badge)](docs/monitoring-api-load-test.md)

O-API is a modular e-commerce backend built with **NestJS**, **TypeScript**, **MongoDB**, and **Redis**, organized around **Domain-Driven Design (DDD)** and **Clean Architecture**. It is being developed as a reusable foundation for SaaS-style products and multi-product backends—not presented as a completed multi-tenant SaaS service.

Its engineering direction emphasizes explicit module boundaries, bounded request and background-work capacity, durable event processing, and shared cloud infrastructure. The current implementation is still evolving; tenant lifecycle, billing/subscription management, complete consumer adoption, and production operations must not be assumed complete.

## Key Features

- **Secure OTP Authentication**: Email and phone OTP registration/login with backend-generated request IDs, hashed OTP storage, atomic verification, expiration, and attempt limits.
- **Protected Account Login**: Password-bearing accounts complete OTP verification and a second password challenge before receiving an access token.
- **Role-Aware Security**: Protected roles include Admin, Seller, Support, and Developer; account status and credential lifecycle are validated during authentication.
- **Credential Lifecycle**: Initial password setup, password changes, administrative password removal for eligible customer accounts, and session/challenge revocation.
- **Email Ownership Verification**: Email changes require verification of the destination address; password-bearing accounts also confirm their current password.
- **Flexible Notifications**: Generic SMTP email transport supports Gmail and other SMTP relays. SMS currently uses the mock adapter unless a real provider is configured.
- **Full E-Commerce Flow**: Products, nested categories, cart, address management, orders, wallet, and payment abstraction.
- **Product Reviews & Ratings**: Reviews, ratings, image uploads, and Like/Dislike interactions with domain-level constraints.
- **Support Ticket System**: Ticket management and real-time communication through Socket.IO.
- **Event-Driven Architecture**: Domain events decouple modules and notification workflows.
- **Concurrent workload controls**: Redis-backed temporary state, global HTTP throttling, bounded admission controls for selected workloads, and bounded background event dispatch. These controls improve overload handling but do not establish a universal high-concurrency capacity guarantee.
- **AWS shared infrastructure**: provider-facing AWS facades for KMS signing/envelope encryption, integrity-checked S3 operations, bounded multipart uploads, and tenant-scoped STS credentials, with IAM/CloudFormation baselines. Real-account deployment remains a separate, unapproved stage.
- **Security & Observability**: JWT authentication, validation, Pino logging, structured monitoring, and optional Sentry monitoring.
- **Docker Ready for local development**: Docker Compose loads API environment variables from the root .env file.


## Reliability & Performance Engineering (v0.26.17 baseline)

This baseline documents the monitoring reliability and controlled HTTP load-testing work associated with the published v0.26.17 version. Later integrated work is documented separately below.

### Four major changes

1. **Distributed monitoring reliability:** Redis Streams coordinate monitoring samples across independent API replicas, with ordered sequence assignment and fencing-aware writes.
2. **Tamper-evident monitoring evidence:** monitoring records are linked through a SHA-256 hash chain and projected into independently rebuildable JSONL evidence files.
3. **Recovery and replica stress coverage:** integration tests exercise four concurrent service replicas, 200 accepted samples, stream ordering, queue drain, projection rebuilds, and Redis outage/reconnect behavior.
4. **Staged API load testing:** a GET-only runner measures throughput, successful RPS, success/throttle rates, status distribution, P50/P95/P99 latency, and per-route metrics; a manual GitHub Actions workflow stores the JSON report.

### Five reliability and test-harness fixes

- Writes load-test reports as one valid JSON document instead of appending multiple JSON documents to the same file.
- Separates HTTP 429 throttling from application/client/server/network failures so rate-limit responses cannot be mistaken for successful traffic.
- Reports route-level metrics independently, exposing which endpoint contributes to latency and failures.
- Rejects absolute, external, malformed, or non-approved load-test paths; the runner uses GET only and does not follow redirects.
- Adds an explicit load-test-only throttler bypass that defaults off and is rejected in production.

### Verified local benchmark (Docker, GET read paths)

The recorded local run against `/products?limit=20` and `/categories` returned only HTTP 200 responses with zero throttles and zero network/4xx/5xx errors while the test-only throttler bypass was enabled:

| Concurrency | Throughput | P95 latency |
|---:|---:|---:|
| 2 | 144.03 RPS | 23.43 ms |
| 5 | 217.79 RPS | 38.58 ms |
| 8 | 240.07 RPS | 53.55 ms |
| 12 | 245.24 RPS | 82.76 ms |
| 16 | 237.83 RPS | 101.54 ms |
| 24 | 254.63 RPS | 136.11 ms |

These are local read-path measurements, not a production capacity guarantee. The results show diminishing throughput gains and rising tail latency at higher concurrency. See [the load-test guide](docs/monitoring-api-load-test.md) for safe execution and interpretation.

### Commands

```bash
pnpm run test:monitoring-reliability
pnpm run test:api-load
pnpm run build
```

The staged network load workflow is manually triggered and requires explicit staging URL/path configuration. Do not disable throttling in production.

---


## Seller Application Verification Engine

Seller onboarding supports four business profiles: `INDIVIDUAL`, `SOLE_PROPRIETOR`, `REGISTERED_COMPANY`, and `OTHER_LEGAL_ENTITY`. Profiles use a discriminated TypeScript union and strict runtime validation; fields from another business type are rejected. Each profile is validated before submission and has a distinct required-document policy:

| Business type | Required documents |
|---|---|
| Individual | Identity front and back |
| Sole proprietor / trade | Identity front and back, business license |
| Registered company | Representative identity, company registration, official gazette, representative authority |
| Other legal entity | Representative identity, legal establishment document, representative authority |

`TAX_REGISTRATION` is accepted as optional supporting evidence for any business type. Document uploads must include a `documentKind` multipart field. Images and PDFs remain subject to the existing per-application upload limits. The backend normalizes images, verifies file signatures, and sends the normalized bytes to ClamAV before writing them to private encrypted storage. Uploads fail closed when ClamAV is unavailable or returns an indeterminate result. Clean documents enter `PENDING_REVIEW`; malware-positive uploads are recorded as `SCAN_FAILED` metadata only and their bytes are never stored. Each document can independently become `APPROVED` or `REJECTED` without automatically rejecting the whole application. Submission requires every required document to pass scanning; final application approval requires every required document to be present and every uploaded document to be `APPROVED`.

The API includes:
- `GET /users/me/seller-applications/:applicationId/verification` — required document list and each document's scan/review state.
- `POST /users/admin/seller-applications/:applicationId/documents/:documentId/review` — independent document decision; a rejection requires a reason.
- Existing applicant and reviewer download endpoints — successful, denied, missing, and failed sensitive-document access attempts are recorded in a bounded audit containing actor, operation, application/document IDs, timestamp, and outcome; file contents, OTPs, and secrets are never logged.

Malware scanning is injected through the `SellerDocumentMalwareScannerPort`; ClamAV is the current adapter and can be replaced without changing the application workflow. Docker Compose includes a persistent ClamAV service. Configure `CLAMAV_HOST=clamav` and `CLAMAV_PORT=3310` in the API environment. The first ClamAV startup may take time while virus definitions are initialized; uploads are intentionally unavailable until the scanner responds cleanly. Docker Compose mounts `./private-data/seller-applications` into the API container for persistent encrypted storage. This directory is excluded from Git and Docker build contexts. Before the first container recreation after enabling this mount, preserve any documents already stored in the old container layer: create the host directory, run `docker cp shop-api:/app/private-data/seller-applications/. ./private-data/seller-applications/` in PowerShell, then recreate the API container. Skip the copy only when no documents have previously been uploaded. Keep the private document encryption key stable and back it up separately; losing it makes stored documents unrecoverable.

## Current architecture and engineering status (December 2026)

The `main` branch now contains the following cross-cutting engineering foundations. Their presence does not mean every business module has adopted them or that the platform is production-ready:

- **Seller Application:** domain-driven onboarding and verification workflows, business-type-specific document policy, malware scanning, private encrypted document storage, lifecycle auditing, bounded upload admission, and operational recovery paths.
- **Shared EventAudit:** a standalone shared event/audit subsystem with versioned event contracts, transactional MongoDB outbox/inbox persistence, Redis Streams delivery, fenced leases, bounded retries, terminal failure handling, authorized/audited replay, append-only audit evidence, reliability signals, checkpoint delivery/recovery, and fault-injection coverage.
- **Shared AWS platform (major infrastructure focus):** a provider-facing AWS module for KMS signing and envelope encryption, integrity-checked S3 object operations, bounded multipart uploads, tenant-scoped STS credential resolution, and reviewed IAM/CloudFormation baselines, with LocalStack integration coverage. The AWS boundary is designed to keep cloud credentials and provider-specific operations out of business modules.
- **Shared composition:** the EventAudit-to-AWS composition boundary is implemented without silently enabling real AWS access or automatically cutting business consumers over to the shared event pipeline.
- **Monitoring and operational controls:** structured logging, reliability/incident operations, migration assessment scripts, and explicit acceptance gates.

### Important integration boundaries

- Shared EventAudit is merged into this branch, but business-consumer migration/cutover is a separate controlled phase. Do not infer that every module publishes or consumes through the shared infrastructure.
- AWS code and LocalStack tests do not mean a real AWS account, IAM role, KMS key, S3 bucket, replica region, or production checkpoint anchor has been provisioned. Real-account testing and deployment remain disabled until separately approved.
- The presence of replay, recovery, checkpoint, and incident controls does not remove the need for operator authorization, runbooks, alerting, and environment-specific acceptance.
- The package metadata is now `v0.26.18`, an unreleased development version. No Git tag or GitHub Release is created by this documentation/version update.

See [SaaS platform and concurrency overview](docs/saas-platform-overview.md), [Monitoring Intelligence](docs/monitoring-intelligence.md), [Experimental Systems and Operational Boundaries](Docs/EXPERIMENTAL-SYSTEMS.md), [Shared EventAudit architecture](docs/architecture/shared-event-audit-infrastructure.md), [Shared AWS platform](docs/shared-aws-platform.md), and [AWS operational acceptance](docs/aws-operational-acceptance.md).

---

## SaaS direction and current boundaries

O-API is intended to provide shared backend foundations for multiple SaaS-oriented products: reusable domain modules, common security and observability, bounded asynchronous processing, and centralized AWS infrastructure. The AWS tenant-storage facade supports trusted tenant context and tenant-scoped STS sessions, but it is an infrastructure primitive—not a complete tenant-management, billing, subscription, or isolation certification system. See the [SaaS platform overview](docs/saas-platform-overview.md) for implemented foundations and remaining work.

## Concurrent request handling and measured evidence

The repository includes HTTP throttling, Redis-backed coordination/state, bounded capacity/admission controls for selected workloads, and a staged GET-only load-test runner. A recorded local Docker read-path run reached **254.63 successful RPS at 24 concurrent workers with 136.11 ms P95 latency** on the tested routes. This is a project-specific local observation, not a general benchmark, SLO, production capacity claim, or proof that all endpoints scale uniformly. The test guide documents its limits and safe execution.

## Architecture Overview

The project is organized into three main layers:

- **Domain**: Entities, value objects, domain events, repository contracts, and business rules.
- **Application**: Controllers, DTOs, services, and use-case orchestration.
- **Infrastructure**: MongoDB/Mongoose persistence, Redis repositories, notification providers, and external gateways.

Shared infrastructure under src/Shared also contains the independent AWS platform, EventAudit contracts/persistence/dispatch/inbox/operations, AWS composition adapters, reliability controls, structured monitoring, and their operational boundaries.

## Tech Stack

- **Framework**: NestJS
- **Language**: TypeScript
- **Database**: MongoDB (Mongoose)
- **Cache / Temporary State**: Redis (ioredis)
- **Authentication**: JWT, bcryptjs, cryptographically generated OTP
- **Validation**: class-validator, class-transformer, Zod
- **Notifications**: Nodemailer SMTP; mock SMS adapter
- **Real-Time Communication**: WebSocket, Socket.IO
- **API Documentation**: Swagger (OpenAPI)
- **DevOps**: Docker, Docker Compose, GitHub Actions
- **Observability**: Pino, optional Sentry

---

## Getting Started

### Requirements

- Node.js compatible with the project's TypeScript toolchain
- pnpm (the repository pins pnpm 10.16.0)
- Docker Engine and Docker Compose (recommended)

### Option 1: Docker Compose (Recommended)

1. Clone the repository:

   ```bash
   git clone https://github.com/Co-Fism/O-API.git
   cd O-API
   ```

2. Create the root .env file from the example:

   ```bash
   cp .env.example .env
   ```

3. Set strong, unique values for JWT_SECRET and OTP_HASH_SECRET. Configure SMTP credentials only if real email delivery is required. Never commit .env.

4. Start the stack:

   ```bash
   docker compose up -d --build
   ```

5. Open the API:
   - **Base URL**: http://localhost:3000
   - **Swagger UI**: http://localhost:3000/api

The Compose file injects the API environment through env_file: .env. Inside Docker, use the Compose service hostnames mongodb and redis in connection settings; do not use localhost for those services.

### Development test accounts

When `NODE_ENV=development`, the container runs `scripts/seed-development-users.mjs` before starting NestJS. It creates these accounts once (it never resets an existing account's password):

| Role | Username |
|---|---|
| USER | `dev_user` |
| CUSTOMER | `dev_customer` |
| SELLER | `dev_seller` |
| ADMIN | `dev_admin` |
| SUPPORT | `dev_support` |
| BOT | `dev_bot` |

Set `DEV_SEED_PASSWORD` in the local `.env` file. It must contain at least 12 characters, including uppercase and lowercase letters, a number, and a symbol. All six local accounts share this password. Change the example value before using it. Existing accounts are left untouched, making repeated container starts safe.

The seeder is skipped unless `NODE_ENV=development`; set `NODE_ENV=production` for production deployments. Never use the development seed password outside a local environment.


### Option 2: Local Development

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Start MongoDB and Redis:

   ```bash
   docker compose up -d mongodb redis
   ```

3. Configure local connection addresses in .env, then run:

   ```bash
   pnpm dev
   ```

4. Build and run the compiled application:

   ```bash
   pnpm build
   pnpm start
   ```

---

## Authentication Overview

### OTP flow

1. The client requests an OTP using an email address or phone number.
2. The API returns a backend-generated requestId; the client keeps it for the matching verification request.
3. The client submits the identifier, requestId, and received code to verify.
4. OTP records are bound to their request, expire, and are consumed atomically. Failed attempts are limited.

The frontend must not generate the OTP requestId. It must use the value returned by the API.

### Password challenge

Accounts that have a password, including protected roles, must complete OTP verification and then submit the password through the matching login endpoint:

- POST /users/login/email-password
- POST /users/login/phone-password
- POST /users/login/username-password

A successful OTP step for a password-protected account returns a backend-generated, short-lived, single-use challengeId, not an access token. The frontend must pass that challenge ID to the password step.

Passwordless customer accounts can complete authentication after successful OTP verification. Protected roles (ADMIN, SELLER, SUPPORT, DEVELOPER) require password authentication.

### Password and email management

- Initial password setup is OTP-protected.
- Password setup/change revokes existing sessions and outstanding login challenges.
- Administrative password removal is restricted to eligible USER/CUSTOMER accounts; associated username credentials are removed together.
- Changing an email requires OTP verification sent to the new address. Password-bearing accounts must also provide their current password. After a successful change, the API returns a replacement access token; the client must replace the old token.

See [Authentication](Docs/AUTHENTICATION.md) and [Authorization](Docs/AUTHORIZATION.md) for the complete flows.

---

## API Documentation

Swagger UI is available at http://localhost:3000/api.

Auth and User endpoints are grouped into focused Swagger sections, including OTP, sessions, profile, registration, password login, email/credentials, and administration.

### Core Modules

- **Auth**: OTP requests and verification, session-aware authentication.
- **Users**: Profiles, registration, credentials, password lifecycle, and administration.
- **Products & Categories**: Product and nested category management.
- **Cart**: Redis-backed cart operations.
- **Addresses**: Shipping address management.
- **Orders & Payments**: Checkout, order lifecycle, and payment gateway abstraction.
- **Reviews**: Product reviews, ratings, and interactions.
- **Wallet**: Wallet-related operations.
- **Support**: Support tickets and Socket.IO messaging.
- **Notifications**: Email delivery through configurable providers.

### SMTP Email Configuration

For local development, NOTIFICATION_PROVIDER=mock uses the mock notification provider. To send real email, configure NOTIFICATION_PROVIDER=smtp and the SMTP variables in .env.

Example Gmail transport:

```dotenv
NOTIFICATION_PROVIDER=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_REQUIRE_TLS=true
SMTP_USER=your-account@gmail.com
SMTP_PASS=your-google-app-password
SMTP_FROM_EMAIL=your-account@gmail.com
SMTP_FROM_NAME=O-API
```

Use a provider-specific app password where required. Do not use your normal mailbox password. Other SMTP services can be used by changing the host, port, and credentials. Port 587 normally uses STARTTLS; port 465 uses implicit TLS with SMTP_SECURE=true.

**Delivery note:** Successful SMTP submission does not guarantee inbox placement. Configure SPF, DKIM, and DMARC for a custom sending domain and monitor delivery reputation. SMS is still handled by the mock adapter in this version.

### Environment Variables

The root .env.example documents the supported configuration, including:

| Variable | Purpose |
|---|---|
| NODE_ENV, PORT | Runtime environment and HTTP port |\n| DEV_SEED_PASSWORD | Shared password for development-only seeded test accounts |
| MONGO_URI | MongoDB connection string |
| REDIS_HOST, REDIS_PORT | Redis connection |
| JWT_SECRET, JWT_EXPIRES_IN | JWT signing and lifetime |
| OTP_HASH_SECRET | Dedicated OTP HMAC secret |
| OTP_MOCK_ENABLED | Explicit local OTP mock behavior |
| NOTIFICATION_PROVIDER | mock or smtp (legacy brevo-smtp remains accepted) |
| SMTP_* | SMTP host, credentials, sender, TLS, and timeouts |
| SENTRY_DSN | Optional Sentry project DSN |

Use strong secrets and keep real credentials outside version control. In production, do not enable OTP mock behavior or use the mock notification provider.

---

## Documentation

- [Authentication](Docs/AUTHENTICATION.md)
- [Authorization](Docs/AUTHORIZATION.md)
- [Error Handling](Docs/ErrorHandelling.md)
- [Support WebSocket Guide](Docs/Use-Web-Socket-(Support-module).md)
- [Project Structure](Structure.md)
- [Optional Phone Number & SMTP Migration](docs/migrations/optional-user-phone-number.md)

## Roadmap

### Completed / Available

- [x] Core DDD and Clean Architecture structure
- [x] Authentication and role-based access control
- [x] OTP-based email and phone verification
- [x] Redis integration for OTP, challenges, and cart state
- [x] Product, category, cart, address, order, and payment modules
- [x] Reviews, ratings, and image handling
- [x] Support tickets and WebSocket infrastructure
- [x] Wallet module
- [x] Swagger / OpenAPI documentation
- [x] Docker Compose environment configuration
- [x] SMTP email adapter
- [x] CI build workflow

### Planned

- [ ] Production SMS provider integration
- [ ] Real payment gateway integration
- [ ] Broader automated unit and end-to-end test coverage
- [ ] Expanded bot and AI-assisted commerce capabilities
- [ ] Administrative control center and feature management

---

## License

This project is licensed under the [MIT License](LICENSE).

---

<div align="center">

**Built with TypeScript, NestJS, and Clean Architecture.**

</div>
