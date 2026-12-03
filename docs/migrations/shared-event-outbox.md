# Shared Domain Event Outbox Migration

Run this idempotent, non-destructive migration before enabling a producer or dispatcher that uses the shared outbox:

```sh
MONGO_URI="mongodb://.../database?replicaSet=rs0" pnpm run migrate:shared-event-outbox
```

The target must be a MongoDB replica set or sharded cluster because business mutation + outbox append, claim + attempt creation, and acknowledgement/retry + attempt completion use MongoDB transactions.

The local Docker Compose MongoDB service bootstraps a single-member `rs0` replica set so transactions work out of the box. This is a local development topology, not a failover topology. CI runs the Outbox against a three-member replica set and explicitly steps down the primary to prove driver recovery. Production should use a properly provisioned multi-member replica set with majority write concern, backups and tested election/failover behavior.

The migration creates and verifies:

- `shared_domain_event_outbox`: unique event identity, due-claim, lease-expiry, tenant lookup and guarded-retention indexes.
- `shared_domain_event_delivery_attempts`: unique attempt identity and unique `(eventId, attemptNumber)` indexes.

The script never deletes records, drops indexes, rewrites existing event data or enables publishing. If a managed index name already exists with a different definition, it aborts and requires manual investigation. Deploy the producer/dispatcher only after this migration completes and transaction support has been verified in the target environment.

The migration is intentionally separate from application startup: production deployments may disable automatic index creation and must control schema changes explicitly.

## Dispatcher rollout and durability boundary

The shared dispatcher is a separate process, not an API-startup side effect. After the Outbox migration has completed and Redis persistence has been verified, build the production image and opt in to the worker profile:

\`\`\`sh
pnpm run migrate:shared-event-outbox
docker compose build event-dispatcher
docker compose --profile event-dispatcher up -d event-dispatcher
docker compose ps event-dispatcher
docker compose logs -f event-dispatcher
\`\`\`

The worker uses the same MongoDB Outbox and publishes the complete immutable envelope to the configured Redis Stream (\`DOMAIN_EVENT_REDIS_STREAM\`). It does not create indexes or mutate schema at startup. Its health heartbeat advances only after both MongoDB and Redis health checks succeed; the Compose health check becomes unhealthy when the heartbeat is stale. Structured metric snapshots are emitted every 60 seconds and contain bounded counters only, never event payloads.

The local Compose Redis service uses AOF with \`appendfsync always\` so an acknowledged \`XADD\` is fsynced before Redis replies. This trades write throughput and latency for a stronger broker-acceptance durability boundary. A production-managed Redis service must provide and document equivalent persistence, replication/failover and backup guarantees; merely enabling AOF with \`appendfsync everysec\` does **not** provide the same acknowledgement guarantee and can lose recently acknowledged writes after host power loss.

The transport is deliberately **at-least-once**, not exactly-once. If Redis accepts an event and the worker dies before MongoDB commits the Outbox acknowledgement, the replacement worker republishes the same \`eventId\` with a new \`attemptId\`. Duplicate stream entries are expected. A consumer must commit its local effects and its Shared Inbox receipt in one MongoDB transaction; never use Redis stream entry identity as the business idempotency key.

The publisher never trims the stream. Do not add \`MAXLEN\`, approximate trimming, or arbitrary key expiry: doing so can discard messages before every consumer has completed. Consumer groups, per-consumer lag monitoring, safe acknowledgement, and a bounded stream-retention/archival policy are explicit rollout gates before production traffic is enabled.

The worker Compose service is opt-in via the \`event-dispatcher\` profile. Enabling it is an operator action; the migration and CI test do not enable production publishing.
