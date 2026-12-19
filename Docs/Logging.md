# Application Logging

O-API writes every application event to the terminal through the existing NestJS/Pino logger. Categorized files are an additional output; they do not replace terminal logs.

## Output directory

Files are written to `logs/` at the process working directory. The directory is ignored by Git. Each category is newline-delimited JSON (`jsonl`) and rotates at approximately 10 MB, keeping three previous files.

| File | Contents |
| --- | --- |
| `slow-operations.jsonl` | MongoDB operations exceeding `MONGODB_SLOW_QUERY_THRESHOLD_MS` |
| `slow-operations-stats.json` | Persistent count, average, minimum, maximum, total time, and slowest-operation rankings |
| `database-changes.jsonl` | Successful MongoDB write commands |
| `database-errors.jsonl` | Failed MongoDB commands |
| `token-events.jsonl` | Token issue and revocation events |
| `security-events.jsonl` | OTP verification failures and account/security actions |
| `server-errors.jsonl` | Unexpected server-side exceptions (5xx and unhandled errors) |
| `client-errors.jsonl` | Client/domain errors (4xx) |
| `throttle-spam.jsonl` | Aggregated Nest throttler exceptions (429); at most one summary record per 30-second window per API process |
| `business-events.jsonl` | Order and payment lifecycle events |
| `background-jobs.jsonl` | Scheduled/background job outcomes |
| `external-services.jsonl` | Email, SMS, and payment-provider failures |
| `infrastructure-incidents.jsonl` | Infrastructure status transitions: disruption detected and recovery |

## Infrastructure status and monitoring evidence

- `GET /status` exposes the public service availability summary only.
- `GET /status/metrics` exposes detailed host/container/process metrics and requires the `x-infra-status-key` header. Set `INFRA_STATUS_API_KEY` to a random secret of at least 32 characters. If it is unset, the detailed endpoint is disabled.
- Host metrics include CPU utilization, logical core count, load average, host RAM total/used/free, uptime, process RSS/heap and event-loop delay. Disk metrics describe the filesystem containing the API working directory. When cgroup memory limits are available, container memory use and limit are reported separately.
- Service checks cover API process, MongoDB, Redis, and SMTP when a real SMTP provider is active. Sentry is treated as an observability destination, not as a healthy service merely because a DSN exists. Payment and SMS are reported as not configured while their adapters remain mock implementations; no payment or message is sent as a synthetic health check.
- Default checks run every 30 seconds; external checks run every 60 seconds. Configure thresholds with `INFRA_DISK_*`, `INFRA_MEMORY_*`, and `INFRA_CPU_*` settings. `INFRA_METRICS_TO_SENTRY=true` emits a Sentry performance span per successful monitoring sample, subject to the configured Sentry trace sampling rate. Every sample is also retained locally independently of Sentry.
- `monitoring-evidence.jsonl` is append-only and hash-chained (SHA-256). Set `INFRA_EVIDENCE_HMAC_SECRET` to a random secret of at least 32 characters before the first sample to add an HMAC-SHA256 signature to each record; keep it outside source control and back it up separately. The chain is verified before new records are appended; verification failure stops evidence appending and reports an error to the terminal.
- `monitoring-evidence.jsonl` is intentionally not rotated because removing earlier records would break the chain. Verify it offline with `node scripts/verify-monitoring-evidence.mjs logs/monitoring-evidence.jsonl`; when HMAC is enabled, provide `INFRA_EVIDENCE_HMAC_SECRET` in the verifier environment and add `--require-hmac` to reject unsigned records. Archive it regularly to access-controlled, immutable/off-host storage and retain the HMAC secret separately. Use one writer per evidence file; give each replica its own evidence file or volume. The local hash chain/HMAC provides tamper evidence, not a trusted timestamp, legal certification, or proof against an administrator who can alter both the host and signing secret. For contractual/compliance-grade evidence, add independent trusted timestamping and immutable retention/WORM storage.
- Sentry receives monitoring spans for charting when sampled, plus incident transitions. Repeated failed checks do not create a new incident each time.

## Classification rules

- A response status alone does not make an event a throttle event. Only `ThrottlerException` contributes to `throttle-spam.jsonl`; unrelated 429 and 409 errors remain client errors. Throttle events are aggregated in one bounded in-memory counter and flushed at most once per 30-second window. Per-request route, IP, request ID, and other attacker-controlled fields are not written. The central Shared Traffic Control middleware uses bounded in-memory counters and does not persist individual 429 records.
- Database change logs contain successful write-command metadata, not query documents or data values.
- Slow-operation statistics group by database and MongoDB command name. The summary ranks operations by cumulative time and by their highest individual duration.
- Request correlation uses server-generated request and trace IDs where available.

## Privacy and operations

Passwords, tokens, OTP values, contact details, user identifiers, request bodies, filters, and query payloads are redacted or excluded. HTTP logs contain route templates and status codes, not raw paths or response headers.

The application continues writing to the terminal if categorized file persistence fails. File rotation is per application process; deployments running multiple replicas should collect logs through their platform logging agent or give each replica its own log volume. Container deployments need a persistent volume mounted at the working directory's `logs/` path if files must survive container replacement.
