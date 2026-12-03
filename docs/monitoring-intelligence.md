# Monitoring Intelligence (MI)

Monitoring Intelligence is an isolated bounded context under `src/Modules/Bots/MI`. It reads existing categorized JSONL logs and turns them into bounded aggregate responses. It does not own log ingestion and does not modify source evidence.

## DDD / Clean Architecture

- `Domain/Entities`: log record and query contracts; no NestJS, filesystem, Redis, or Sentry dependencies.
- `Domain/Repositories`: repository port consumed by the application layer.
- `Application/Services`: range validation, aggregation, latency percentiles, error grouping, and overview use cases.
- `Application/Controllers`: authenticated HTTP adapter; ADMIN and DEVELOPER roles only.
- `Infrastructure/Repositories`: JSONL adapter that reads current and rotated categorized log files.
- `MI.module.ts`: dependency-injection composition root.

The application depends on the domain repository port. The JSONL implementation is injected through the `IIntelligenceLogRepository` token.

## Endpoints

All endpoints require a valid JWT and ADMIN or DEVELOPER role.

- `GET /monitoring/intelligence/overview?range=24h`
- `GET /monitoring/intelligence/errors?range=24h`
- `GET /monitoring/intelligence/slow-operations?range=24h`

Supported ranges: `1h`, `6h`, `12h`, `24h`, `3d`, `7d`, `30d`.

## Data and integrity boundaries

- Reads: `logs/*.jsonl` and the existing three rotated generations for each category.
- Reads are bounded to 32 MiB per query and at most 8 MiB per file, distributed across selected categories and rotations; only the latest complete lines in each bounded tail are considered.
- Records are filtered by event timestamp and requested range.
- Malformed individual JSONL lines are skipped; a malformed line does not make the entire report unavailable.
- The source logs are never rewritten, deleted, or normalized in place.
- This first version analyzes categorized application logs. It does not yet query Sentry, Redis monitoring evidence, container metrics, or audit exports.
- Reports are bounded aggregates, not a cryptographically verified evidence export. Use the existing monitoring evidence history endpoint when chain verification is required.

## Test

```bash
pnpm run test:monitoring-intelligence
```
