# Shared Traffic Control

## Request admission

Every inbound HTTP request passes through one central Express admission middleware before body parsing, validation, authentication guards, controllers, or business services. Rejected requests receive 429; an unavailable or uncertain distributed counter decision fails closed with 503.

## Policy layers

The route catalog is centralized in `TrafficControl.route-policies.ts`. Policies match HTTP method plus a segment-aware route template; `:id` matches exactly one path segment. Every matching layer composes in one atomic Redis decision:

- a server-scoped per-IP catch-all applies to every route;
- a server-scoped aggregate ceiling caps all routes on each server;
- route-specific per-IP budgets are global across replicas;
- route aggregate budgets are global across replicas and protect a single endpoint from distributed traffic.

Unknown routes never bypass the catch-all. Query strings and parameter values are excluded from policy identity and Redis keys. Route policies are initial conservative guardrails for relatively small deployments, not production capacity guarantees.

## Container resource discovery

At process initialization, read-only discovery checks cgroup v2/v1 CPU quota and memory limit/current usage, with host values as fallback. It also checks free space on known mount paths. It does not access the Docker Socket, mutate container limits, or infer disk IOPS from volume size.

A bounded capacity factor scales route-specific defaults. The base per-IP safety guardrail remains fixed, so a large host cannot silently weaken this baseline. The current profile is retained in the private policy registry. A future authorized runtime operation can re-run discovery and atomically replace generated defaults without rebuilding or restarting Docker.

## Runtime governance and EventAudit

The registry remains private to TrafficControlModule. There is no public HTTP policy-management endpoint, CLI, or parallel role/permission system. PCC will own authorization for viewing, changing, resetting, and managing policies by actor and scope through replaceable ports.

Externally initiated policy changes must be authorized by PCC and durably recorded through Shared EventAudit before the new immutable snapshot becomes active. This implementation step does not expose a user-facing policy mutation path until that EventAudit/PCC governance boundary is wired; no un-audited policy update is accepted as an operational feature.

## Boundaries and failure behavior

- Engine depends on replaceable counter-store and policy-source ports.
- Redis uses a dedicated connection; Traffic Control has no MongoDB or broad Redis-module dependency.
- Resource discovery is read-only and separate from enforcement.
- Redis outage or uncertain counter decision returns 503; no local-memory fallback.
- Exhausted policy returns 429 with `Retry-After`.
- Raw IPs, actor IDs, query strings, and route parameter values are not stored in Redis keys.
- Trust only explicitly configured ingress proxy hops.
- Application admission cannot prevent upstream bandwidth saturation; CDN/WAF/edge filtering remains necessary for volumetric DDoS.
