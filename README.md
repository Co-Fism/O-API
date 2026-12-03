# O-API (E-Commerce Backend)

> [!WARNING]
> **TESTING / EXPERIMENTAL ONLY — NOT RECOMMENDED FOR REAL-WORLD OR PRODUCTION USE.**
>
> O-API is currently a development and testing project. Its features, security controls, operational behavior, integrations, and deployment procedures have not been established as production-ready. A successful build or CI run does not constitute a production-readiness or security certification. Do not use it to process real customer data, payments, identity documents, or other sensitive production workloads. Use isolated test data and infrastructure only.

<h2 align="center">Proposed v0.30.0 Milestone</h2>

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

[![Version](https://img.shields.io/badge/version-v0.26.17-blue?style=for-the-badge)](https://github.com/Co-Fism/O-API/releases/tag/v0.26.17)
[![Monitoring](https://img.shields.io/badge/Monitoring-Redis%20%2B%20Hash%20Chain-8A2BE2?style=for-the-badge)](docs/monitoring-api-load-test.md)
[![Load Testing](https://img.shields.io/badge/Load%20Testing-Staged%20%7C%20P95%20%7C%20P99-orange?style=for-the-badge)](docs/monitoring-api-load-test.md)

A modular REST API for an e-commerce platform, built with **NestJS** and **TypeScript** using **Domain-Driven Design (DDD)** and **Clean Architecture** principles.

## Key Features

- **Enterprise Product System (experimental):** enterprise product workflows and their supporting application/module integration.
- **Seller Application & Verification (experimental):** business-profile-specific onboarding, required-document policies, malware scanning through ClamAV, private encrypted document storage, per-document review decisions, and bounded audit records for sensitive document access.
- **Monitoring Intelligence (experimental):** monitoring intelligence and analysis integrated with the distributed monitoring infrastructure.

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
- **Security & Observability**: JWT authentication, validation, Redis-backed ephemeral state, Pino logging, and optional Sentry monitoring.
- **Docker Ready**: Docker Compose loads API environment variables from the root .env file.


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


## Recent Major Engineering Changes (December 2026)

**Version status:** the package's currently published version remains `v0.26.17`. The proposed `v0.30.0` is a consolidated pre-1.0 milestone only; it is not a published package version, Git tag, or GitHub Release. The heading and versioning proposal below must not be interpreted as a release announcement.

The following work has been integrated into the project. These are implementation and testing milestones, **not a claim of production readiness**:

- **Enterprise Product System:** integrated enterprise product workflows into the application composition and CI workflow, with dedicated integration coverage for master-product behavior.
- **Seller Application security and verification:** added business-type-specific onboarding policies for individual, sole-proprietor, registered-company, and other-legal-entity profiles; strict profile validation; required-document rules; file-signature checks and image normalization; fail-closed ClamAV scanning; private encrypted persistent storage; independent document approval/rejection; verification endpoints; bounded upload admission controls; and bounded audit logging for sensitive document access. Malware-positive uploads retain metadata only and their file bytes are not stored.
- **Monitoring Intelligence:** integrated monitoring intelligence with the Enterprise Product System branch while preserving module-specific configuration, guards, filters, and validation behavior.
- **Monitoring reliability and evidence:** strengthened distributed monitoring coordination with Redis Streams, ordered sequence assignment and fencing-aware writes; tamper-evident SHA-256 hash-chain records; JSONL evidence projections and rebuild/recovery coverage. These controls provide tamper evidence and stale-writer mitigation, not an absolute filesystem fencing guarantee.
- **Monitoring Intelligence data handling:** added bounded log-reading budgets, route-metadata-based grouping, identifier redaction, safer error categorization, and HTTPS enforcement for AI providers in production configuration.
- **CI and integration coverage:** expanded CI to exercise Monitoring Intelligence, distributed monitoring reliability/recovery, API load checks, Enterprise Product, Seller Application security/OTP/recovery/audit, capacity controls, and live HTTP E2E suites on the relevant integration branch. CI success is evidence of the executed test set only, not production certification.
- **Load-test safeguards:** retained GET-only staged load testing, explicit path validation, route-level latency/error reporting, and a test-only throttler bypass that defaults off and is rejected in production.

### Versioning recommendation

The next consolidated release is proposed as **v0.30.0**. The project has not yet made a stable production release, so retaining major version zero correctly communicates pre-1.0 status under Semantic Versioning. Moving from v0.26.17 to v0.30.0 gives this substantial feature and architecture milestone a clear, memorable version while keeping it explicitly pre-stable. The patch component is `0` because v0.30.0 is the initial proposed version for this milestone, not a corrective patch release; subsequent fixes to that release would increment it to v0.30.1, v0.30.2, and so on. This is a recommendation only; no v0.30.0 release or tag is implied by this README. Keep the project marked experimental until production-readiness work, independent security review, deployment validation, and operational testing are complete.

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

## Architecture Overview

The project is organized into three main layers:

- **Domain**: Entities, value objects, domain events, repository contracts, and business rules.
- **Application**: Controllers, DTOs, services, and use-case orchestration.
- **Infrastructure**: MongoDB/Mongoose persistence, Redis repositories, notification providers, and external gateways.

Shared infrastructure under src/Shared contains cross-cutting authentication, configuration, guards, filters, security, Redis, storage, and utility concerns.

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

- [Experimental Systems: Enterprise Product, Seller Application & Monitoring Intelligence](Docs/EXPERIMENTAL-SYSTEMS.md)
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
