# Address Migration — Phase 7.4 Controlled Cutover and Legacy Retirement

**Status:** Cutover contract and operational gates defined; execution is blocked pending Phase 7.3 evidence and explicit approval.  
**Branch:** `feature/address-controlled-cutover-v4`  
**Parent:** `feature/address-migration-reconciliation-v3`  
**Canonical identity:** BSON ObjectId, represented outside Mongo persistence as lowercase 24-hex text.

## 1. Purpose and non-negotiable boundary

Phase 7.4 moves traffic from the legacy Address API/storage contract to the canonical Address aggregate contract, then retires the legacy surface only after independently verifiable safety gates pass.

This document does **not** authorize a production or local-data cutover by itself. A green CI run is code verification, not evidence that a database has been reconciled. The migration runner's dry-run report, its exact plan fingerprint, and an operator approval are required before any `--apply` operation.

No endpoint is silently reinterpreted, no legacy ObjectId is cast into a different identity, and no historical Order is rewritten.

## 2. Ownership and responsibility boundaries

| Concern | Owning module / boundary | Explicitly out of scope |
|---|---|---|
| Address aggregate, validation, country policy application, address lifecycle and Address API | Address | User account profile policy, checkout/order lifecycle |
| Country policy files and runtime validation | Address policy runtime | PCC settings UI, owner authorization, policy approval or policy database |
| Future policy authoring, authorization, rollout approval and tenant/platform policy selection | PCC, when its relevant capability exists | Address must not depend on PCC being available today |
| Canonical account full name, sender-profile completion, session revocation and replacement token issuance | User | Address-scoped sender label must not mutate an existing canonical User full name |
| Checkout selection and immutable shipping snapshot creation | Order | Historical Order reads must not resolve current live Address |
| Outbox, committed audit records and shared reliability infrastructure | Shared EventAudit / infrastructure | Address must not create a parallel audit subsystem |
| Legacy compatibility and cutover orchestration | Address API composition / deployment configuration | No business policy duplicated in controllers or Order |

Address remains independently operable with its checked-in JSON country policies. A future PCC adapter may supply approved policy selection/configuration through a replaceable port; it must not move address validation or geography rules into PCC.

## 3. Preconditions — all are mandatory

Cutover is blocked unless every item below has evidence attached to the release/change record:

1. Phase 7.1 owner inventory is current; the documented owner confirmation of no external clients/jobs is revalidated immediately before cutover.
2. Phase 7.2 canonical AddressId and transaction-boundary changes are merged in stack order and the deployed application build uses that contract.
3. Phase 7.3 full required CI matrix is green on the exact candidate head; no required step is skipped, conditionally omitted, or masked.
4. An unbounded read-only dry-run was executed against the exact target database and environment. Record source counts, canonical aggregate counts, existing ledger counts, quarantine counts/reasons, collisions, and the 64-character `planFingerprint`.
5. The dry-run report has zero unexplained conflicts. Every quarantined legacy row has an explicit disposition; no missing country, geography, owner, or sender data is guessed.
6. The reviewed fingerprint is unchanged immediately before apply. Apply is run only with that exact fingerprint and against a replica set/sharded cluster with a verified backup and tested restore path.
7. Post-apply reconciliation proves source-to-ledger-to-target counts and ownership. Historical Orders are verified unchanged, including both `addressId` and `shippingAddress`.
8. API and deployment rollback artifacts are available and the rollback owner/on-call is assigned.
9. The change record contains explicit owner approval for the cutover window. CI success or the absence of observed traffic is not a substitute for approval.

If the owner-confirmed empty-data statement remains true, the live dry-run must prove it. Do not infer zero rows from the statement.

## 4. Cutover sequence

### Gate A — Freeze and baseline

- Freeze legacy Address writes for the approved window, or reject new legacy writes with a documented retryable response; do not silently accept writes that are not represented in the canonical model.
- Keep the legacy read path available only for the bounded rollback window.
- Capture database backup metadata, collection counts, index definitions, application version, active country policy code/version/digest and current feature configuration.
- Run the full unbounded dry-run and retain its JSON output and fingerprint.

### Gate B — Reconcile

- Review every conflict and quarantine by reason and owner.
- Apply only the reviewed plan fingerprint.
- Verify every transitional UUID has exactly one durable mapping and one canonical aggregate identity.
- Legacy `addresses` rows remain quarantined unless a separately reviewed, country- and sender-complete business mapping exists. The Phase 7.3 identity runner does not copy them.
- Do not rewrite historical Order references or snapshots.

### Gate C — Switch new traffic

- Deploy the candidate build with canonical Address API and checkout paths enabled.
- New address create/read/update/default/delete operations use only `address_aggregates` and canonical AddressId.
- Order checkout reads the canonical Address aggregate once and stores its immutable shipping snapshot.
- Keep legacy routes isolated as an explicit compatibility surface during the rollback window. They must not write into the canonical collection through an implicit adapter.
- Observe request/error rates, ownership denials, optimistic concurrency conflicts, EventAudit/Outbox failures, checkout failures and policy validation failures. Logs and metrics must not include names, phone numbers, postal codes, street details, tokens or other address PII.

### Gate D — Stabilize and retire

- Complete the agreed observation window with no unresolved correctness, authorization, audit or checkout regressions.
- Re-run read-only reconciliation and verify no new legacy writes or consumers appeared.
- Only then submit a separate removal change for legacy controller/service/repository/schema/provider and the old `addresses` collection.
- Legacy collection archival/deletion is a separately approved data-retention operation with verified backup/restore and legal retention review; it is not part of API cutover.
- Remove old routes only after the external-consumer inventory is revalidated and the rollback window has formally closed.

## 5. Rollback policy

Rollback is deployment/configuration rollback, not reverse data mutation.

- Before canonical writes begin: restore the previous application version and unfreeze the legacy API.
- After canonical writes begin: keep canonical records and the identity ledger intact; roll back traffic only to a build that can safely read the canonical model. Do not route new writes back to the legacy store unless a separately tested reverse synchronization protocol exists.
- Never delete the ledger, cast canonical ObjectIds back to UUIDs, reverse-map without the durable ledger, or rewrite Order snapshots.
- If reconciliation, EventAudit transactionality, owner scoping, or checkout snapshot invariants fail, stop the rollout and preserve both source and target evidence for investigation.

## 6. Feature and configuration policy

- No user-controlled or public request parameter may select legacy/canonical storage.
- The active API mode is deployment-owned and must fail closed on invalid values. A future implementation may expose a narrowly scoped server configuration such as `ADDRESS_API_MODE`, but it must not be added as a decorative flag: every route/provider binding and readiness check must consume it consistently.
- Country policy selection remains governed by Address's validated JSON policy registry and deployment configuration. No fallback to a different country policy is allowed on missing/disabled/invalid policy.
- PCC integration is deferred until PCC exposes an explicit policy-source and authorization contract. Until then, JSON policy files remain the source of truth.
- The sender-profile feature key remains owned by the User integration contract. Disabling profile completion must not disable address-scoped sender-name capture when the address policy permits it, and an existing User full name must never be overwritten by an address-specific sender name.

## 7. Observability and acceptance criteria

Required low-cardinality metrics / structured events:

- legacy versus canonical route request count (route template and result class only);
- canonical aggregate create/update/delete/default-switch outcomes;
- migration ledger counts by source kind and status;
- quarantine/conflict counts by machine-readable reason;
- EventAudit/Outbox transaction failure counts;
- checkout success/failure and snapshot creation outcomes;
- country policy code/version/digest and policy validation result.

Do not put owner IDs, AddressIds, names, phone numbers, postal codes, street details, tokens or raw request bodies into metric labels or general logs. Any restricted diagnostic correlation must use the existing approved correlation/event identifiers and redaction controls.

Acceptance requires: complete CI matrix green on the exact head; zero skipped mandatory steps; reviewed dry-run fingerprint; successful apply reconciliation if there are records; unchanged Orders; successful checkout and Address API smoke tests; owner-scoped access tests; EventAudit transaction tests; rollback rehearsal; and explicit cutover approval.

## 8. Phase status and next action

Phase 7.4 implementation of the cutover contract is documented. The operational cutover and legacy retirement remain **blocked** until Sections 3 and 7 are evidenced.

The next safe operation is a read-only, unbounded Phase 7.3 dry-run against the intended local database. Review its output before requesting approval for `--apply`. No `--apply`, endpoint redirect, legacy route removal, collection deletion, or historical Order mutation is authorized by this phase document.

Token issuance failure-injection remains deferred to Phase 8, as previously directed.
