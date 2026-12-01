# O-API staged API load test

This runner sends **GET requests only** to explicitly approved routes. It does not create, update, delete, register, pay, or otherwise mutate business data.

## Safety first

- Never point this test at production unless a separate, approved maintenance/load-test window exists.
- Configure a staging or local Docker URL and read-only routes. The runner rejects absolute URLs and never follows redirects.
- Keep the concurrency ceiling conservative; increase it only after reviewing the previous report and server/database capacity.
- Use a dedicated read-only test account if authentication is required. Store the complete Authorization header value as the `STRESS_AUTHORIZATION` secret.
- Do not put credentials in the target URL or commit tokens to the repository.
- The API currently configures three global throttling windows: 10 requests/second, 100 requests/minute, and 1,000 requests/hour. A high-speed load test will therefore produce HTTP 429 responses by design. Do not interpret 429 as a 5xx/server failure or disable production throttling to improve a benchmark.

## Run locally

PowerShell:

```powershell
$env:STRESS_BASE_URL = "http://localhost:3000"
$env:STRESS_TEST_PATHS = "/products?limit=20,/categories"
$env:STRESS_STAGES = "2,5,8"
$env:STRESS_MAX_CONCURRENCY = "8"
$env:STRESS_DURATION_SECONDS = "20"
$env:STRESS_TIMEOUT_MS = "10000"
$env:STRESS_REPORT_FILE = "artifacts/docker-load-report.json"
node scripts/api-load-test.mjs
```

Run the runner tests with:

```sh
node --test tests/api-load-test.test.mjs
```

## Metrics

Each concurrency stage reports total requests and RPS, successful 2xx requests and successful RPS, success rate, 429 throttled count/rate, other 4xx count, 5xx count, network errors, non-throttle error rate, status distribution, and min/P50/P95/P99/max response latency.

The `errorRate` and optional `STRESS_MAX_ERROR_RATE` threshold exclude HTTP 429 because throttling is reported separately. This does not mean throttled requests succeeded: use `successRate` and `throttledRate` to assess the configured request policy.

This is an HTTP read-path load test. It does not by itself prove write-path correctness, payment behavior, database durability, multi-hour soak stability, or production capacity. Those require dedicated scenarios and explicit staging data fixtures.
