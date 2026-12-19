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

Each concurrency stage reports aggregate requests and RPS, successful 2xx requests and successful RPS, success rate, 429 throttled count/rate, other 4xx count, 5xx count, network errors, non-throttle error rate, status distribution, and min/P50/P95/P99/max response latency. It also includes `pathMetrics`, with the same metrics calculated independently for every configured route. Compare these route-level P95/P99 and successful RPS values to identify which endpoint drives latency or errors. Set `STRESS_DOCKER_CONTAINER=shop-api` to sample the API container with `docker stats` during each stage. The report then includes CPU and memory percentage average/P95/maximum, sample count, and latest memory usage. If Docker metrics collection fails, the runner fails rather than silently omitting those measurements.

The `errorRate` and optional `STRESS_MAX_ERROR_RATE` threshold exclude HTTP 429 because throttling is reported separately. This does not mean throttled requests succeeded: use `successRate` and `throttledRate` to assess the configured request policy.

This is an HTTP read-path load test. It does not by itself prove write-path correctness, payment behavior, database durability, multi-hour soak stability, or production capacity. Those require dedicated scenarios and explicit staging data fixtures.


## Traffic Control measurement example

Run the existing GET-only runner against your local Docker stack (PowerShell):

```powershell
$env:STRESS_BASE_URL = "http://localhost:3000"
$env:STRESS_TEST_PATHS = "/addresses/v2,/users/me,/sellers"
$env:STRESS_STAGES = "2,4,8"
$env:STRESS_MAX_CONCURRENCY = "8"
$env:STRESS_DURATION_SECONDS = "20"
$env:STRESS_TIMEOUT_MS = "10000"
$env:STRESS_DOCKER_CONTAINER = "shop-api"
$env:STRESS_REPORT_FILE = "artifacts/traffic-control-load-report.json"
node scripts/api-load-test.mjs
```

Use a dedicated test identity and set `STRESS_AUTHORIZATION` only if the chosen routes require authentication. Confirm each route is safe to read with the current local dataset. Start with low concurrency, inspect the JSON report, and only then increase the stages. HTTP 429 responses are expected evidence that a Traffic Control budget was enforced; they are reported separately from service errors.

The central Traffic Control admission middleware remains enabled during this test. `THROTTLE_DISABLE_FOR_LOADTEST` bypasses only the separate Nest throttler; it does not bypass Traffic Control. Do not disable the system being measured.


## Multi-source Docker mode

The multi-source runner starts separate ephemeral Node containers on the same user-defined Docker network as the API. Each worker receives its own Docker network address; the coordinator verifies that the reported source IPv4 addresses are unique before labeling the report multi-source. It does not spoof `X-Forwarded-For` or change proxy trust.

Requirements:

- The API container must be running (default: `shop-api`).
- The API container must be attached to exactly one Docker network, or set `STRESS_DOCKER_NETWORK` to one of its attached networks.
- The worker image must already exist locally (default: `node:22-slim`, matching the API Dockerfile base). If it is not cached, pull it explicitly with `docker pull node:22-slim`.
- The Compose API service DNS name is `api` by default. The runner rewrites localhost targets to that service name for workers; override with `STRESS_DOCKER_API_HOST` only when your network uses another verified alias.
- The host running the coordinator needs Docker CLI access and permission to bind-mount the repository's `scripts` directory read-only.

PowerShell example:

```powershell
$env:STRESS_BASE_URL = "http://localhost:3000"
$env:STRESS_TEST_PATHS = "/addresses/v2,/users/me,/sellers"
$env:STRESS_AUTHORIZATION = "Bearer YOUR_TEST_TOKEN"
# Separate privileged Developer / High-Access Admin token for protected live metrics:
$env:STRESS_METRICS_AUTHORIZATION = "Bearer YOUR_PRIVILEGED_TEST_TOKEN"
$env:STRESS_INFRA_STATUS_KEY = "YOUR_INFRA_STATUS_API_KEY"
$env:STRESS_SOURCE_COUNT = "3"
$env:STRESS_STAGES = "3,6,9"
$env:STRESS_MAX_CONCURRENCY = "9"
$env:STRESS_DURATION_SECONDS = "20"
$env:STRESS_TIMEOUT_MS = "10000"
$env:STRESS_DOCKER_API_CONTAINER = "shop-api"
$env:STRESS_DOCKER_WORKER_IMAGE = "node:22-slim"
$env:STRESS_REPORT_FILE = "artifacts/traffic-control-multi-source-report.json"
node scripts/api-load-test-multi-source.mjs
```

Each stage distributes total concurrency across source containers (for example, concurrency 8 across 3 sources becomes 3, 3, and 2 workers). Workers wait for a shared start time; the report records each worker's start skew and blocks capacity calibration if any worker starts more than 500ms outside the barrier. The coordinator aggregates raw request samples before calculating combined percentiles. The report lists each worker's verified source IP, request count, per-route metrics, and API-container CPU/memory samples. API CPU is normalized against the effective CPU capacity reported by Docker; raw Docker CPU percentage remains available in the nested CPU summary. The actual number of sources in a stage is the smaller of `STRESS_SOURCE_COUNT` and that stage's concurrency.

Before running with diagnostic sampling, set `INFRA_STATUS_API_KEY` in the API container's untracked `.env` to a new random secret of at least 32 characters, then recreate the API container. Generate one with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Use the same value in `STRESS_INFRA_STATUS_KEY`; never paste it into chat or commit it. `STRESS_METRICS_AUTHORIZATION` must be a token for a Developer or High-Access Admin/Owner account (it may be the same as `STRESS_AUTHORIZATION` if that test identity has the required access).

When both `STRESS_METRICS_AUTHORIZATION` and `STRESS_INFRA_STATUS_KEY` are supplied, the coordinator samples the protected `GET /status/metrics/load-test-sample` endpoint during the stage. This endpoint requires a Developer or High-Access Admin/Owner account plus the `INFRA_STATUS_API_KEY`; it returns API-process event-loop lag P95 and MongoDB/Redis ping round-trip measurements. The coordinator computes stage P95 values from those samples. These are dependency ping probes, not per-command MongoDB/Redis profiler percentiles. Keep both credentials out of source control and reports. If the protected probe cannot be accessed, the runner fails rather than silently presenting an incomplete sample.

The runner does not set `THROTTLE_DISABLE_FOR_LOADTEST`, does not disable Shared Traffic Control, and does not change policy budgets. For a full-stack test of both NestJS throttling and Shared Traffic Control, make sure the API container's `.env` has `THROTTLE_DISABLE_FOR_LOADTEST=false` (or omit it). If it is true, only the separate NestJS throttler is bypassed; Shared Traffic Control admission remains enabled. It is expected that per-route aggregate or total-server quotas may still produce 429 responses even when source IPs differ. That is a valid policy result, not evidence of backend saturation.

Each stage includes a `calibrationSample` only when all required measurements are present, there are at least three diagnostic samples, non-throttle errors are at most 1%, and Traffic Control throttling is at most 1%. It uses successful RPS, API-container CPU normalized to effective CPU capacity, memory utilization, event-loop lag P95, and MongoDB/Redis ping P95. The report includes explicit `calibrationBlockers` whenever any requirement is unmet. Three valid stages are still required by the offline analyzer. A 429-limited stage is deliberately excluded from backend capacity calibration even though it remains useful for evaluating Traffic Control policy behavior.

## Capacity calibration boundary

The offline analyzer in `src/Shared/TrafficControl/TrafficControlCapacityCalibration.ts` needs ordered samples for throughput, P95 latency, non-throttle error rate, API CPU/memory utilization, event-loop lag, MongoDB P95, and Redis P95. The single-source runner provides HTTP and container CPU/memory measurements only. The multi-source runner can additionally collect stage-aligned event-loop lag and MongoDB/Redis ping P95 through the protected infrastructure probe endpoint. Those dependency measurements are ping round-trip probes, not per-command profiler percentiles. Never fill missing metrics with zero or substitute unrelated host averages.

Use `successfulRps` (2xx responses per second), not offered `throughputRps`, as the analyzer's sustainable throughput input. Include the measured `throttledRate`; the analyzer treats a 429 rate above its configured threshold as policy saturation, so a per-IP or route quota cannot be mistaken for backend capacity. Until all required signals are collected for a representative workload, the load report is diagnostic only and must not be used to set a new capacity limit. Once complete, feed the samples to `analyzeTrafficControlCapacity`; it identifies the first saturation stage and applies a conservative 65% headroom to the preceding sustainable successful throughput. No-saturation and already-saturated-at-first-stage runs produce no recommendation. Calibration never mutates active Redis policies.
