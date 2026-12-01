# O-API staged API load test

This runner sends **GET requests only** to explicitly approved routes on a dedicated staging environment. It does not create, update, delete, register, pay, or otherwise mutate business data.

## Safety first

- Never point this test at production unless a separate, approved maintenance/load-test window exists.
- Configure a staging URL and read-only routes. The runner rejects absolute URLs and never follows redirects.
- Keep the concurrency ceiling conservative; increase it only after reviewing the previous report and server/database capacity.
- Use a dedicated read-only test account if authentication is required. Store the complete Authorization header value (for example, `Bearer …`) as the `STRESS_AUTHORIZATION` GitHub Actions secret.
- Do not put credentials in the target URL or commit tokens to the repository.

## Run locally

PowerShell:

```powershell
$env:STRESS_BASE_URL = "https://staging.example.test"
$env:STRESS_TEST_PATHS = "/api-json,/catalog"
$env:STRESS_STAGES = "10,25,50,100"
$env:STRESS_MAX_CONCURRENCY = "100"
$env:STRESS_DURATION_SECONDS = "15"
$env:STRESS_AUTHORIZATION = "Bearer <read-only-token>" # optional
$env:STRESS_REPORT_FILE = "artifacts/api-load-report.json"
node scripts/api-load-test.mjs
```

Run the runner tests with:

```sh
node --test tests/api-load-test.test.mjs
```

## Run from GitHub Actions

1. Add repository variable `STRESS_BASE_URL` (staging origin).
2. Add repository variable `STRESS_TEST_PATHS` (comma-separated, approved GET paths; for example `/api-json,/catalog`).
3. Optionally add secret `STRESS_AUTHORIZATION` for a read-only test identity.
4. Optionally set `STRESS_MAX_ERROR_RATE` (fraction, e.g. `0.02`) and `STRESS_MAX_P95_MS` (milliseconds) to enforce environment-specific acceptance criteria.
5. Open **Actions → API Load Test → Run workflow** and choose a conservative ramp.

No default latency/error SLO is imposed because acceptable limits must be agreed for the actual staging hardware and workload. If the optional thresholds are unset or zero, the run reports measurements without declaring an SLO failure.

## Metrics

Each concurrency stage reports request count, elapsed time, throughput (requests/second), error rate (HTTP 4xx/5xx and network/timeouts), status distribution, and min/P50/P95/P99/max response latency. The JSON report is uploaded as a 30-day workflow artifact.

This is an HTTP read-path load test. It does not by itself prove write-path correctness, payment behavior, database durability, multi-hour soak stability, or production capacity. Those require dedicated scenarios and explicit staging data fixtures.
