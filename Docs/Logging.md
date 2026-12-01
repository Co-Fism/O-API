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
| `throttle-spam.jsonl` | Actual Nest throttler exceptions (429) only |
| `business-events.jsonl` | Order and payment lifecycle events |
| `background-jobs.jsonl` | Scheduled/background job outcomes |
| `external-services.jsonl` | Email, SMS, and payment-provider failures |
| `infrastructure-incidents.jsonl` | Infrastructure status transitions: disruption detected and recovery |

## Infrastructure status

The public `GET /status` endpoint returns the current overall status, last check time, and individual service states. Current probes cover the API process, MongoDB ping, Redis ping, and filesystem disk capacity.

Statuses are `operational`, `degraded_performance`, and `major_outage`. Disk usage defaults to degraded at 85% and major outage at 95%. Checks run every 30 seconds by default; configure the interval and disk thresholds with `INFRA_MONITOR_INTERVAL_MS`, `INFRA_DISK_DEGRADED_PERCENT`, and `INFRA_DISK_OUTAGE_PERCENT`.

Only state transitions are recorded. A service disruption is logged once when it begins, repeated failed checks do not create duplicate incident entries, and recovery is logged once with the incident duration. Disruptions and recoveries are also sent to Sentry when a DSN is configured. Local incident logging continues independently if Sentry is unavailable.

The status endpoint does not expose raw driver errors or connection details. External email and payment providers are not actively probed yet; their delivery failures continue to use the existing external-service logs.

## Classification rules

- A response status alone does not make an event a throttle event. Only `ThrottlerException` is written to `throttle-spam.jsonl`; unrelated 429 and 409 errors remain client errors.
- Database change logs contain successful write-command metadata, not query documents or data values.
- Slow-operation statistics group by database and MongoDB command name. The summary ranks operations by cumulative time and by their highest individual duration.
- Request correlation uses server-generated request and trace IDs where available.

## Privacy and operations

Passwords, tokens, OTP values, contact details, user identifiers, request bodies, filters, and query payloads are redacted or excluded. HTTP logs contain route templates and status codes, not raw paths or response headers.

The application continues writing to the terminal if categorized file persistence fails. File rotation is per application process; deployments running multiple replicas should collect logs through their platform logging agent or give each replica its own log volume. Container deployments need a persistent volume mounted at the working directory's `logs/` path if files must survive container replacement.
