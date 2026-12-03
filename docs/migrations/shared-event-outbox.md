# Shared Domain Event Outbox Migration

Run this idempotent, non-destructive migration before enabling a producer or dispatcher that uses the shared outbox:

```sh
MONGO_URI="mongodb://.../database?replicaSet=rs0" pnpm run migrate:shared-event-outbox
```

The target must be a MongoDB replica set or sharded cluster because business mutation + outbox append, claim + attempt creation, and acknowledgement/retry + attempt completion use MongoDB transactions.

The migration creates and verifies:

- `shared_domain_event_outbox`: unique event identity, due-claim, lease-expiry, tenant lookup and guarded-retention indexes.
- `shared_domain_event_delivery_attempts`: unique attempt identity and unique `(eventId, attemptNumber)` indexes.

The script never deletes records, drops indexes, rewrites existing event data or enables publishing. If a managed index name already exists with a different definition, it aborts and requires manual investigation. Deploy the producer/dispatcher only after this migration completes and transaction support has been verified in the target environment.

The migration is intentionally separate from application startup: production deployments may disable automatic index creation and must control schema changes explicitly.
