# Address production SLO and alert acceptance worksheet

**Status:** `PENDING_MEASUREMENTS`  
**Production approval:** `NOT_APPROVED`

This worksheet is the required evidence record for setting Address production SLOs and alert thresholds. Do not copy CI-only latency or throughput numbers into production targets. Targets remain blank until measurements come from a representative production-like deployment and the service owner approves them.

## 1. Environment and workload identity

| Field | Measured value |
|---|---|
| Environment / deployment reference | |
| Build SHA and release version | |
| Measurement date and timezone | |
| MongoDB server version and replica-set topology | |
| MongoDB dataset size and collection counts | |
| Redis version, topology and persistence mode | |
| API instance count and resource limits | |
| EventAudit / Outbox configuration | |
| Tenant count and active-user estimate | |
| Address aggregate count and growth assumption | |
| Order snapshot volume and retention profile | |
| Load generator and evidence artifact reference | |

The workload profile must describe request mix, tenant distribution, concurrency, warm-up, sustained duration, burst profile, and dataset size. Record enough detail to reproduce the measurement.

## 1A. Local simulated recovery evidence

Complete this section after the Docker rehearsal in `address-phase8-operations.md`. These fields document a reproducible developer-environment exercise only; they must not be copied into production SLO, RPO or RTO approval.

| Evidence | Recorded value |
|---|---|
| Local simulation status | `PENDING` |
| Build SHA | |
| Source MongoDB version / replica-set identity | |
| Recovery MongoDB version / replica-set identity | |
| Database Tools versions | |
| Synthetic Address creation through Swagger | |
| EventAudit / Outbox verification | |
| Full backup archive SHA-256 | |
| Backup duration | |
| Restore verification duration | |
| Restored Address read through Swagger | |
| New Address + EventAudit append on restored API | |
| Order snapshot before/after Address mutation | |
| Address, User/token, EventAudit and Order suite results | |
| Blocked checks and their missing dependencies | |
| Evidence receipt location | |

Use `PASS`, `FAIL`, or `BLOCKED` for each check. A blocked cross-module check must name the missing dependency; it is not a pass. Do not include PII, tokens, credentials or MongoDB URIs in this worksheet.

## 2. Required measurements

For each Address route—create, list, get, update, set-default and delete—record request count, throughput, p50, p95, p99 and maximum latency. Separate successful responses from validation/authentication 4xx, rate-limit 429, dependency-retryable 503 and unexpected 5xx. Do not hide dependency failures inside a single aggregate error percentage.

| Measurement | Required evidence |
|---|---|
| API latency and throughput | Per-route latency distribution and sustained/burst throughput |
| Availability and error budget | Successful eligible requests, excluded client errors, 429/503/5xx breakdown |
| MongoDB saturation | Primary/secondary health, elections, operation latency, pool saturation, replication lag |
| Redis/session/token | Availability, command latency, lost replies, token-revocation completion and failure rate |
| EventAudit/Outbox | Append transaction latency, append failures, oldest pending event age, retry/attempt counts |
| Application recovery | Time to recover after MongoDB, Redis and EventAudit dependency faults |
| Backup/restore | Archive duration/size, restore-verification duration, SHA-256 receipt and tool/server versions |
| Historical integrity | Order snapshot immutability and Address/User consistency after restore |

Record the raw evidence artifact for every measurement. A green CI run proves regression coverage; it is not a production SLO baseline.

## 3. Owner-approved SLO and alert targets

Complete the target, measurement window, alert threshold, severity and owner columns only after section 2 is measured. Alert thresholds must be derived from the approved SLO and observed saturation behavior, not guessed independently.

| Service objective | Measured baseline | Approved target | Alert threshold / window | Severity | Owner |
|---|---|---|---|---|---|
| Address API availability | | | | | |
| Address create p95 / p99 | | | | | |
| Address read p95 / p99 | | | | | |
| Address update/default/delete p95 / p99 | | | | | |
| Unexpected 5xx and dependency 503 budget | | | | | |
| Sustained and burst capacity | | | | | |
| MongoDB replication lag / failover recovery | | | | | |
| Redis token-revocation latency | | | | | |
| EventAudit append latency and failure rate | | | | | |
| Outbox oldest-event age and backlog | | | | | |
| Recovery Point Objective (RPO) | | | | | |
| Recovery Time Objective (RTO) | | | | | |

## 4. RPO and RTO measurement protocol

- Before a controlled recovery drill, write a uniquely identifiable durable marker through the normal application/EventAudit path and record its event ID and commit time in the drill evidence.
- After restore and oplog replay, verify whether that exact marker exists and whether all required application invariants pass. Record the last confirmed recoverable marker as the recovery point.
- Measure RPO from the declared incident/data-loss boundary to that verified recovery point. Do not infer RPO from backup start time or archive duration.
- Measure RTO from the declared recovery start to restored service readiness, including application health checks, Address create/read, EventAudit append, token revocation and Order snapshot verification.
- Keep the operator restore receipt's `restoreVerificationDurationMs` as a technical restore measurement only; it is not automatically the production RTO.

## 5. Retention and archive approval

| Policy | Proposed behavior / evidence | Owner decision |
|---|---|---|
| Address aggregate soft-delete and receipt idempotency | Receipts remain durable; same-key retries do not resurrect deleted aggregates | |
| EventAudit record retention | Append-only audit records remain permanent | |
| Outbox event retention / cleanup | Document event-specific retention and cleanup evidence | |
| Backup archive retention and encryption | Record storage location, encryption, access control and retention period | |
| Restore receipt retention | Record where signed receipts are stored and who can access them | |

## 6. Acceptance and sign-off

Do not close the Phase 8 operational gate until all of the following are true:

- [ ] Measurements were captured from a representative production-like workload and are reproducible.
- [ ] SLO targets and alert thresholds are populated and approved by the service owner.
- [ ] RPO and RTO were measured using a durable marker and a complete recovery verification, not estimated.
- [ ] Dependency-outage and failover recovery behavior was rehearsed.
- [ ] Order snapshot immutability and Address/User consistency were verified after restore.
- [ ] Archive and receipt retention, encryption, access and cleanup responsibilities were approved.
- [ ] The final restore receipt and raw measurement artifacts are retained in the approved evidence location.

| Approval | Value |
|---|---|
| Service owner | |
| Approval reference | |
| Approved at (UTC) | |
| Release / build SHA | |
| Final decision | `PENDING` |

**Until this worksheet is complete and signed, production SLOs, alert thresholds, RPO/RTO and Phase 8 production readiness remain unapproved.**
