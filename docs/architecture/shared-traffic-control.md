# Shared Traffic Control

## Purpose

Every inbound HTTP request passes through one central admission middleware before body parsing, validation, authentication guards, controllers, or business services. A request is either admitted to the application pipeline or rejected centrally with 429. Business modules do not implement rate-limit counters, keys, TTL handling, or 429 responses.

Internal jobs or service operations that do not enter through HTTP can use `TrafficControlEngine.execute({ module, operation, actorId, ip }, work)`.

## Enablement and local startup

Traffic Control is part of the API process, not a separately launched service. It is always enabled for inbound HTTP requests; there is intentionally no environment flag that disables admission.

- Docker Compose: set `REDIS_HOST=redis` and `REDIS_PORT=6379` in `.env`. Compose waits for the Redis service health check before starting the API.
- Running the API directly on the host: use `REDIS_HOST=127.0.0.1` and `REDIS_PORT=6379` when Redis is published on localhost.
- `TRAFFIC_CONTROL_SERVER_ID` is optional. Set a stable value when replicas should share one server-scoped quota; replicas with different values get independent server-scoped budgets. If omitted, the process hostname is used.

Start the stack with `docker compose up -d --build`; start only the API process in a host development workflow with `pnpm dev` after MongoDB, Redis, and the other required dependencies are available. Confirm Redis responds to `PING` and inspect the API logs for startup errors. If the dedicated Redis connection is unavailable, admission rejects requests with 503 rather than silently bypassing protection.

## Request lifecycle

1. Nest's implicit body parser is disabled.
2. The central Express admission middleware runs as the first application middleware and uses only transport metadata (method, path, trusted client IP).
3. The engine resolves all applicable policy layers and asks the configured counter-store adapter for one atomic decision.
4. An allowed request continues to body parsing and the normal Nest lifecycle.
5. A rejected request receives 429 and `Retry-After`; controller/business code is never invoked.
6. If the distributed counter store is unavailable or its decision is uncertain, admission fails closed with 503. The response code distinguishes the bounded cause: `TRAFFIC_CONTROL_REDIS_NOT_READY`, `TRAFFIC_CONTROL_REDIS_COMMAND_FAILED`, `TRAFFIC_CONTROL_REDIS_CONNECTION_LOST`, `TRAFFIC_CONTROL_REDIS_INVALID_RESPONSE`, `TRAFFIC_CONTROL_POLICY_UNAVAILABLE`, `TRAFFIC_CONTROL_ACTOR_IDENTITY_MISSING`, or `TRAFFIC_CONTROL_INTERNAL_ERROR`. Response messages remain generic and never expose Redis errors, keys, IPs, or actor identifiers.

This first stage is deliberately pre-authentication. Actor-specific limits will be added as a separate authenticated stage after the authentication lifecycle is integrated; the pre-auth stage never trusts a client-supplied user ID.

## Modular boundaries and storage

- `TrafficControlEngine` depends on the `TrafficControlCounterStore` and `TrafficControlPolicySource` ports only.
- `TrafficControlRedisCounterStore` is the current distributed atomic-counter adapter. Its Redis connection is owned by TrafficControlModule; the module does not import the broad Redis module.
- Traffic Control has no MongoDB dependency and writes no request records to a relational/document database.
- Policy snapshots are immutable, validated, versioned in-memory configuration. The mutable registry is private to the TrafficControl module and is not exported to business modules.
- A future storage adapter can replace Redis without changing the engine or business modules. Distributed quotas require a shared atomic coordination backend; an in-process-only fallback is intentionally forbidden because it would silently split quotas across replicas.
- Bounded process-local telemetry counters record allow/reject/unavailable totals by a fixed module allowlist. No raw IP, user ID, route parameter, or per-request database write is used. Failure telemetry also keeps fixed-cardinality counters by the failure reason above; it stores no exception text or request identity.

## Policy composition

Every matching policy is evaluated, not only the most-specific policy. The mandatory catch-all policy therefore remains active when module-specific policies are introduced later. This allows independent layers (global safety ceiling and module-specific budgets) to compose atomically.

The route classifier explicitly covers Address, Auth, Cart, Order, Payment, Product, Category, Review, User, Wallet, Support, Monitoring, Infrastructure Status, Enterprise Product, and Seller endpoints. Unknown paths are grouped into a bounded `other` bucket.

The current default is one server-scoped, per-IP catch-all policy with 10 requests/second, 100/minute, and 1,000/hour. These are initial guardrails, not production capacity commitments. Module-specific budgets are intentionally a later step.

## Scope and server identity

Every policy chooses one of two scopes:

- `server`: independent budget for each configured server identity.
- `global`: all API servers share the same Redis budget.

Set `TRAFFIC_CONTROL_SERVER_ID` to a stable identity for the quota domain. Replicas that should share one server budget must use the same value. When unset, the runtime uses the OS hostname.

## Security and PCC integration seam

- Client IP is taken from Express's resolved `request.ip`; do not enable broad `trust proxy`. When deployed behind a proxy, trust only the exact ingress/load-balancer hops.
- Raw actor IDs and IPs are never placed in Redis keys; identities are SHA-256-derived.
- Policy updates are not exposed through HTTP or business-module injection.
- PCC is not connected in this phase. A future PCC adapter must authenticate a privileged caller, authorize the exact policy-management capability, validate the entire snapshot and expected version, reject rollback/replay, publish a signed/versioned snapshot to every replica, require acknowledgements, and write an immutable security audit record. PCC must not be allowed to bypass the admission engine or alter storage credentials.
- No PCC dependency is introduced into domain or business modules.

## Operational limits

- A Redis outage returns 503; no local-memory fallback.
- A depleted policy returns 429 with `Retry-After`.
- Load-test bypass is accepted only outside production; environment validation rejects it in production.
- Application-level admission cannot stop volumetric traffic that saturates upstream bandwidth. CDN/WAF/edge filtering remains necessary for network-layer DDoS.
