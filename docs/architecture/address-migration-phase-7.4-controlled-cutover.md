# Address Migration — Phase 7.4 Final Cutover and Legacy Retirement

**Status:** Code-level legacy API retirement is implemented by the Phase 7.4.1 retirement change. Production deployment verification remains a release responsibility. No data migration or collection drop was executed.
**Canonical identity:** BSON ObjectId, represented outside Mongo persistence as lowercase 24-hex text.

## 1. Final architecture and ownership

| Concern | Owner |
|---|---|
| Address aggregate, lifecycle, validation, JSON country policies, Address API | Address |
| Canonical account identity, sender-profile completion, sessions and token issuance | User |
| Checkout selection and immutable shipping snapshots | Order |
| Outbox, committed audit and shared reliability | Shared EventAudit |
| Future policy authoring, authorization and rollout approval | PCC, through a future replaceable adapter only |

Address remains independently operable without PCC. JSON country-policy files remain the current source of truth. No business rules are duplicated in controllers or Order.

## 2. Code-level retirement completed

The only registered Address HTTP controller is the aggregate controller mounted at `/addresses/v2`. The legacy `/addresses` controller and its application service, repository port/adapter, Mongoose schema, mapper, legacy entity, and obsolete DTO/value-object files are removed from runtime source.

The Address module registers only `AddressAggregatePersistenceSchema` in `address_aggregates`. Order depends only on the Address aggregate application contract. No legacy-to-canonical redirect or dual-write exists.

The old MongoDB `addresses` collection is deliberately **not dropped or rewritten** by this code change. The Phase 7.3 migration runner can inspect legacy rows and durably quarantine unsupported records; it does not copy incomplete legacy rows into active aggregates or guess country/geography/sender fields. Physical archive/drop remains a separate data-retention operation requiring a verified backup/restore and explicit approval.

## 3. Empty-data disposition

The project owner confirmed there is no meaningful real Address dataset to migrate and no deployed/external client, job, or integration consuming the legacy API or collection. This is an owner confirmation, not a database count.

Accordingly:
- Do not run `--apply` against the empty developer database.
- Do not run a meaningless production-style dry-run against an empty local database merely to satisfy a checklist.
- Migration behavior is exercised with isolated Mongo integration fixtures in CI, including fingerprint drift, collisions, quarantine, retry/resume, and historical Order isolation.
- If a future target environment is found to contain legacy or transitional records, stop before mutation and run the unbounded read-only dry-run against that exact target. Review counts, ledger/quarantine outcomes, collisions, and plan fingerprint. Apply only with the exact reviewed fingerprint, verified backup/restore, and explicit owner approval.
- If any unexpected legacy records are discovered, preserve them; do not delete, coerce, or silently import them.

## 4. Non-negotiable invariants

- New Address operations use only `address_aggregates` and canonical AddressId.
- Historical Order `addressId` and immutable `shippingAddress` snapshots are not rewritten and are never resolved through live Address.
- Aggregate mutation, Outbox append, and COMMITTED Audit append remain in one Mongo transaction.
- No PII appears in migration logs, metrics, or EventAudit payloads.
- No PCC dependency, no hidden dual-write, no endpoint reinterpretation, and no test weakening/skipping/suppression.
- Token issuance failure-injection remains deferred to Phase 8.

## 5. Rollback and release

Before deploying the retired-route build, retain the previous deployment artifact and documented rollback owner. If rollback is needed before canonical writes, restore the previous application version. After canonical writes begin, roll back only to a build that can safely read canonical aggregates; never reverse-map or rewrite Order snapshots.

Release verification must cover the canonical Address API, owner isolation, EventAudit transactionality, country-policy loading, checkout snapshot creation, and error/latency monitoring. Logs and metrics must not include names, phone numbers, postal codes, street details, tokens, or raw request bodies.

## 6. Phase 7 closure

Phase 7.1 inventory, 7.2 canonical identity/transaction boundary, 7.3 dry-run-first reconciliation foundation, 7.4 cutover contract, and 7.4.1 code-level legacy retirement are integrated into `main`.

No real-data migration was necessary under the owner-confirmed empty-data condition. No `--apply`, physical collection deletion, historical Order mutation, or production deployment is claimed by this change. The legacy collection is retained as inert historical data until a separately approved retention operation.
