# O-API staged API load test

This runner sends **GET requests only** to explicitly approved routes. It does not create, update, delete, register, pay, or otherwise mutate business data.

## Safety first

- Never point this test at production unless a separate, approved maintenance/load-test window exists.
- Configure a staging or local Docker URL and read-only routes. The runner rejects absolute URLs and never follows redirects.
- Keep the concurrency ceiling conservative; increase it only after reviewing the previous report and server/database capacity.
- Use a dedicated read-only test account if authentication is required. Store the complete Authorization header value as the `STRESS_AUTHORIZATION` secret.
- Do not put credentials in the target URL or commit tokens to the repository.
- The API normally enforces three global throttling windows: 10 requests/second, 100 requests/minute, and 1,000 requests/hour. HTTP 429 responses are expected when those limits are reached.

## Local Docker load-test mode

For a capacity test against your own local Docker stack, you may explicitly disable the global NestJS throttler:

```dotenv
NODE_ENV=development
THROTTLE_DISABLE_FOR_LOADTEST=true
```

Add those two settings to your local, untracked `.env` file, then recreate the API container so it reloads the environment:

```powershell
docker compose up -d --force-recreate api
```

Verify the API is healthy, then run the staged load runner. When testing is finished, set `THROTTLE_DISABLE_FOR_LOADTEST=false` (or remove the setting) and recreate the API container again.

**Hard safety rule:** environment validation rejects `THROTTLE_DISABLE_FOR_LOADTEST=true` when `NODE_ENV=production`, so the API will refuse to start rather than run without throttling. The flag defaults to false. Do not enable it in staging or production. Disabling throttling removes an important abuse/DoS protection; keep the test local and use conservative concurrency.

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

Each concurrency stage reports aggregate requests and RPS, successful 2xx requests and successful RPS, success rate, 429 throttled count/rate, other 4xx count, 5xx count, network errors, non-throttle error rate, status distribution, and min/P50/P95/P99/max response latency. It also includes `pathMetrics`, with the same metrics calculated independently for every configured route. Compare these route-level P95/P99 and successful RPS values to identify which endpoint drives latency or errors.

The `errorRate` and optional `STRESS_MAX_ERROR_RATE` threshold exclude HTTP 429 because throttling is reported separately. This does not mean throttled requests succeeded: use `successRate` and `throttledRate` to assess the configured request policy.

This is an HTTP read-path load test. It does not by itself prove write-path correctness, payment behavior, database durability, multi-hour soak stability, or production capacity. Those require dedicated scenarios and explicit staging data fixtures.
