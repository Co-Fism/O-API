# Experimental Systems: Enterprise Product, Seller Application & Monitoring Intelligence

> **Testing and experimentation only.** These systems are not approved for real-world or production workloads. Their presence, security controls, and passing automated tests do not establish production readiness or independent security certification.
>
> Version context: the repository package version remains `v0.26.17`. The consolidated `v0.30.0` milestone is proposed only; no release or tag is implied.

This document summarizes the major systems integrated into the current main branch and records their intended boundaries. It is an engineering overview, not a deployment approval or a substitute for reviewing the implementation and environment-specific configuration.

## 1. Enterprise Product System

The Enterprise Product System is integrated into the application composition and the relevant CI workflow. It has dedicated integration coverage for enterprise master-product behavior.

The integration should be treated as an experimental module boundary. Do not assume that its workflows, data model, authorization policy, or operational behavior have been independently validated for production use.

## 2. Seller Application and Verification

Seller onboarding supports business-profile-specific validation and document policies for:

- `INDIVIDUAL`
- `SOLE_PROPRIETOR`
- `REGISTERED_COMPANY`
- `OTHER_LEGAL_ENTITY`

The implementation includes strict profile validation, required-document rules, file-signature checks, image normalization, ClamAV malware scanning, private encrypted persistent storage, per-document review decisions, verification endpoints, upload admission controls, and bounded audit records for sensitive document access.

### Upload and review behavior

- Document uploads identify their `documentKind` and are checked against the selected business profile.
- Images are normalized and file signatures are checked before clean bytes are persisted.
- ClamAV scanning is fail-closed: unavailable or indeterminate scanner results do not permit an upload to proceed as clean.
- Malware-positive uploads retain scan metadata only; their file bytes are not stored.
- Clean documents enter a pending-review state and can be approved or rejected independently.
- Application approval depends on the required-document and review-state rules; a successful upload alone does not verify a seller.
- Sensitive document access attempts are recorded in a bounded audit trail. File contents, OTPs, and secrets must not be written to those audit records.

### Storage and operational cautions

Private encrypted document storage depends on persistent storage being mounted correctly and the encryption key remaining stable and backed up separately. Losing the key can make stored documents unrecoverable. Preserve existing container-layer data before changing to a new persistent mount where applicable.

The ClamAV service may need time to initialize definitions. Uploads are intentionally unavailable until the scanner can provide a clean result. Do not bypass scanning or convert scanner failures into successful upload responses.

## 3. Monitoring Intelligence

Monitoring Intelligence is integrated with the distributed monitoring infrastructure and Enterprise Product integration branch. Its handling includes bounded log/evidence-reading budgets, route-metadata-based grouping, identifier redaction, safer error categorization, and HTTPS enforcement for AI providers in production configuration.

These controls reduce exposure and bound processing, but they do not make arbitrary logs safe to disclose. Treat monitoring output as potentially sensitive and keep access restricted.

## 4. Distributed monitoring reliability and evidence

The monitoring pipeline includes:

- Redis Streams coordination for samples across service replicas.
- Ordered sequence assignment and fencing-aware write checks.
- SHA-256 hash-chain records for tamper evidence.
- JSONL evidence projections with rebuild and recovery support.
- Integration coverage for concurrent replicas, ordering, queue draining, projection rebuilds, and Redis outage/reconnect scenarios.

### Important integrity limitation

A hash chain can make modification, deletion, or reordering detectable when verification is performed against a trusted chain head. Fencing-aware checks reduce stale-writer risk. However, a file-backed implementation cannot make the filesystem atomically reject an old fencing token between validation and a subsequent write. Do not interpret these mechanisms as an absolute split-brain guarantee or legally certified evidence. Strict multi-writer guarantees require storage that atomically enforces fencing or a single-writer authority.

## 5. CI and test coverage

The integrated test workflows cover relevant portions of:

- Enterprise Product integration.
- Seller Application domain, verification, malware scanning, security, OTP, recovery, lifecycle audit, upload admission, and HTTP end-to-end behavior.
- Monitoring Intelligence.
- Distributed monitoring reliability and recovery.
- API load-test safeguards and route-level measurements.

A green workflow proves only that the tests in that workflow passed for that commit and environment. It does not prove production capacity, deployment safety, complete threat coverage, data durability, payment correctness, or operational readiness. Local, CI, and staging evidence must be distinguished; do not claim a real-infrastructure property based only on deterministic fakes.

## 6. Required boundary before any real deployment

Before considering any real-world deployment, the project needs, at minimum:

1. Independent security review and threat-model validation.
2. Real-infrastructure tests for Redis, MongoDB, shared storage, ClamAV, and multi-replica failure scenarios.
3. Deployment-specific backup, restore, encryption-key, retention, and incident-response validation.
4. Payment and notification provider verification with safe test credentials and non-production data.
5. Load, soak, recovery, and failure-injection testing against the intended deployment topology.
6. Review of every privileged endpoint, file-access path, and sensitive-data logging path.

Until those activities are completed and explicitly accepted, O-API and these systems remain experimental and are **not recommended for real-world or production use**.

## Related documentation

- [Main README](../README.md)
- [Project structure](../Structure.md)
- [Authentication](AUTHENTICATION.md)
- [Authorization](AUTHORIZATION.md)
- [Monitoring and API load-test guide](../docs/monitoring-api-load-test.md)
