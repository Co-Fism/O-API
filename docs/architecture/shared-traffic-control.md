# Shared Traffic Control

## Request admission

Every inbound HTTP request passes through one central Express admission middleware before body parsing, validation, authentication guards, controllers, or business services. Helmet and CORS are installed before admission so browser clients can read 429 and 503 responses. Rejected requests receive 429; an unavailable or uncertain distributed counter decision fails closed with 503. CORS preflight requests are handled before admission and do not consume quota.

## Policy layers

The route catalog is centralized in `TrafficControl.route-policies.ts`. Dedicated method + route-template budgets currently cover only implemented HTTP workflows in:

- Address v2;
- User identity/profile/account completion;
- Seller Application and Seller storefront/product read workflows.

This is an intentional readiness boundary, not a claim that every API module has its own policy. Other modules and unknown paths receive the generic server-scoped per-IP and total-server catch-all limits until their routes and operational behavior are ready for dedicated budgets.

Every matching layer composes in one atomic Redis decision:

- a server-scoped per-IP catch-all applies to every route;
- a server-scoped aggregate ceiling caps all routes on each server;
- route-specific per-IP budgets are global across replicas;
- route aggregate budgets are global across replicas and protect a single endpoint from distributed traffic.

Global route quotas use fixed shared values. They are never scaled using each replica's local CPU/memory profile, because replicas with different resources must not send inconsistent limits to the same Redis counter. Only the server-local total ceiling is scaled by the bounded local capacity factor. Route templates match path segments exactly; `:param` matches one segment. Query strings and parameter values are excluded from policy identity and Redis keys.

## Container resource discovery

At process initialization, read-only discovery checks cgroup v2/v1 CPU quota and memory limit/current usage, with host values as fallback. It also checks free space on known mount paths. It does not access the Docker Socket, mutate container limits, or infer disk IOPS from volume size.

A bounded capacity factor (1..8) scales only the server-local aggregate ceiling. The base per-IP safety guardrail remains fixed, so a large host cannot silently weaken this baseline. The current profile is retained in the private policy registry. On application startup, the registry emits one structured `traffic_control.ready` log record containing the detected CPU/RAM/disk profile, capacity factor, policy version, and active policy budgets. After the HTTP listener starts, bootstrap independently pings the dedicated Redis client and verifies that an enabled catch-all policy exists, then prints a compact Compose-visible line such as `[O-API][TRAFFIC-CONTROL][HEALTHY] 16C8GBM30GBD-NETNA-R1-P13-OK`. The signature fields are CPU cores, memory limit, available disk, network capacity (always `NETNA` until a trusted measurement exists), Redis ping (`R1`/ `R0`), active policy count, and final status. A failed Redis ping or missing catch-all produces `DEGRADED`, never a false success. `getOperationalSnapshot()` exposes the same safe, read-only view to trusted in-process diagnostics; it contains no IPs, actor IDs, tokens, or request samples. To inspect the latest startup snapshot from Windows PowerShell:

```powershell
docker compose logs api --since=5m | Select-String 'traffic_control.ready'
```

The same command works from a shell by replacing `Select-String` with `grep`.

Resource discovery is intentionally startup-only; there is no background polling or automatic runtime re-tuning. To re-detect the current container limits and rebuild generated default policies, run:

```bash
docker compose restart api
```

This is the supported reset operation for the current phase: the API process starts again, reads its actual cgroup/mount limits, and reconstructs its in-memory policy snapshot. It does not delete Redis counters or reset their TTL windows. If Docker resource limits or Compose configuration were changed, recreate the container so Docker applies the new limits:

```bash
docker compose up -d --force-recreate api
```

Both commands are native Compose operations; no separate CLI container, Docker Socket mount, or host-control daemon is introduced.

## Capacity calibration design

The current capacity factor is a conservative hardware/container heuristic, not a measured RPS promise. CPU and available memory are useful upper-bound signals, but the sustainable request rate also depends on route cost, event-loop delay, MongoDB/Redis latency, connection pools, and downstream services. Disk free space is reported for operations visibility; it is not currently used to increase request quotas.

A pure calibration analyzer is now available in `TrafficControlCapacityCalibration.ts`. It accepts already-collected samples and identifies the first saturation knee; it does not generate traffic, persist results, or modify live policy. The complete measurement runner, environment fingerprinting, durable calibration history, and operator approval flow remain future work. The intended exercise is explicit and staging/offline only, never an automatic production stress test:

1. Run representative read, write, authentication, and upload workflows separately against a staging deployment.
2. Increase concurrency in controlled steps while recording achieved throughput, p50/p95/p99 latency, timeout/5xx rate, event-loop lag, CPU throttling, memory pressure, and MongoDB/Redis latency/pool saturation.
3. Identify the first saturation knee: the point where latency/error/dependency pressure rises disproportionately as offered load increases.
4. Set the sustainable budget below that knee with configurable headroom (initial design target: 60–70% of measured knee throughput), and keep per-route budgets constrained by the weakest downstream dependency.
5. Store the calibration result with environment/container fingerprint, workload profile, measurement time, and tool version. Treat stale or mismatched results as advisory only and fall back to the conservative resource heuristic.
6. Re-run only when an operator explicitly requests calibration in staging or after a material deployment/resource change.

A measured capacity profile must never raise the global shared per-route budget from one replica's local result. Per-replica total ceilings may use local capacity; shared route budgets need a coordinated deployment-wide policy derived from all relevant replicas and shared dependency limits. Until this calibration pipeline exists and is validated, the existing capacity factor remains provisional.

## Runtime governance and EventAudit

The registry remains private to TrafficControlModule. There is no public HTTP policy-management endpoint, no separate CLI binary, and no parallel role/permission system. The native Compose restart/recreate commands above are lifecycle operations, not a policy-management interface.

A dedicated future PCC integration boundary is reserved under `src/Modules/PlatformControlCenter/TrafficControl/`. It is intentionally only an architecture seam at this stage: this branch does not contain the user's PCC access-level/role management implementation, and this folder must not invent a duplicate authorization system. PCC will eventually own authorization for viewing, changing, approving, and managing policies by actor and scope through a replaceable adapter.

Externally initiated policy changes must be authorized by PCC and durably recorded through Shared EventAudit before the new immutable snapshot becomes active. Until that governance boundary is implemented, no remote policy mutation endpoint is exposed.

## Boundaries and failure behavior

- Engine depends on replaceable counter-store and policy-source ports.
- Redis uses a dedicated connection; Traffic Control has no MongoDB or broad Redis-module dependency.
- Resource discovery is read-only and separate from enforcement.
- Redis outage or uncertain counter decision returns 503; no local-memory fallback.
- Exhausted policy returns 429 with `Retry-After`.
- Raw IPs, actor IDs, query strings, and route parameter values are not stored in Redis keys.
- Trust only explicitly configured ingress proxy hops.
- Application admission cannot prevent upstream bandwidth saturation; CDN/WAF/edge filtering remains necessary for volumetric DDoS.

## Verification

The unit suite covers policy composition, route classification, fallback behavior, middleware ordering, and fail-closed decisions. CI also runs a real-Redis integration test with two independent Redis clients/engines to verify atomic shared quotas under concurrency, expiry, and server-scoped isolation.
