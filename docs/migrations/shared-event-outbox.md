# Shared Domain Event Outbox Migration

Run this idempotent, non-destructive migration before enabling a producer that writes to the shared outbox:

```sh
MONGO_URI="mongodb://.../database?replicaSet=rs0" pnpm run migrate:shared-event-outbox
```

The target must be a MongoDB replica set or sharded cluster because the producer must commit its business mutation and outbox insert in the same transaction. The migration creates the `shared_domain_event_outbox` collection and its unique identity, claim, lease-expiry, tenant lookup and retention indexes.

The script never deletes records, drops indexes, rewrites existing event data or enables publishing. If an existing index with a managed name has a different definition, it aborts and requires manual investigation. Deploy the producer only after this migration completes and transaction support has been verified in the target environment.

The migration is intentionally separate from application startup: production deployments may disable automatic index creation and must control schema changes explicitly.
