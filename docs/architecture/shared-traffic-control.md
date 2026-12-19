# Shared Traffic Control

## Purpose

All HTTP modules use one application-level admission system. Module code does not define or duplicate rate-limit counters, Redis keys, TTL handling, or 429 responses. The global Nest guard classifies the matched route and delegates to `Shared/TrafficControl`.

Internal jobs or service operations that do not enter through HTTP can use `TrafficControlEngine.execute({ module, operation, actorId, ip }, work)`.

## Runtime design

- `TrafficControlHttpGuard`: one global guard for HTTP traffic across all modules.
- `TrafficControlEngine`: evaluates all matching policy windows through one atomic Redis Lua script.
- `TrafficControlPolicyRegistry`: immutable, versioned in-process policy snapshots; validates replacements with optimistic version checks.
- Redis: dedicated fail-fast client; offline queue and command replay are disabled. An unavailable or uncertain Redis decision fails closed with 503. A rejected budget returns 429 and `Retry-After`.
- Redis keys contain only SHA-256-derived identities, not raw user IDs or IP addresses.
- Existing `RedisCapacityLimiter` remains a separate concurrency/lease primitive. Rate limits and concurrent-work leases are different controls.

## Scope and server identity

Every policy chooses one of two scopes:

- `server`: independent budget for each configured server identity.
- `global`: all API servers share the same Redis budget.

The default policy is server-scoped and subject-scoped by client IP, with 10 requests/second, 100/minute, and 1,000/hour for each module/operation pair. It is a starting guardrail, not a production capacity commitment.

Set `TRAFFIC_CONTROL_SERVER_ID` to a stable, unique identifier for the quota domain. If several API replicas on one physical server should share one server budget, give those replicas the same ID. If every container/replica should have an independent budget, use a unique ID per replica. When unset, the runtime uses the OS hostname.

## Policy matching

Policies can target a module and operation, with wildcard fallback:

1. exact module + exact operation
2. exact module + wildcard operation
3. wildcard module + exact operation
4. wildcard module + wildcard operation

A more-specific match replaces the less-specific fallback; multiple policies at the same specificity are evaluated together. Supported subjects are actor, IP, and server. Every policy defines one or more fixed windows.

The registry exposes `replacePolicies(next, expectedVersion)`. A future PCC adapter should:
1. authorize the policy change in PCC;
2. validate the complete proposed snapshot and expected version;
3. publish the same versioned snapshot to every API replica;
4. wait for acknowledgement/health confirmation;
5. emit the corresponding PCC audit record.

**PCC is not connected in this phase.** The Shared layer intentionally has no dependency on PCC. The registry is the integration seam; persistence, cross-replica policy distribution, PCC authorization/UI, and durable change audit must be delivered in a separate integration phase before describing live PCC policy management as available.

## HTTP classification

The guard derives module from the first route segment (with explicit aliases for core modules) and operation from the HTTP method: GET/HEAD/other = read, POST = create, PUT/PATCH = update, DELETE = delete. All controllers are covered without importing Traffic Control into every module.

For accurate IP-based policies, Express `trust proxy` must only trust the actual ingress/load-balancer hops. Never trust arbitrary client-supplied forwarding headers.

## Operational behavior

- Redis outage: fail closed with 503; no local-memory fallback.
- Budget exhausted: 429 with `Retry-After`.
- Load-test bypass remains available only when `THROTTLE_DISABLE_FOR_LOADTEST=true` outside production; production environment validation rejects it.
- Metrics and administrative policy endpoints are not included yet.
- Do not use CI defaults as production SLOs; tune per-module policies from representative traffic measurements.
