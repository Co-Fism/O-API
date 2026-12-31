# NPCC Trusted Bootstrap and Root of Trust

**Status:** Architecture disposition defined; deployment adapter and operational rehearsal are not implemented or accepted by this document.

## Purpose

PCCUsers cannot safely invent its first Owner. The ordinary `PCCActorContextFactory` requires an already provisioned, ACTIVE PCC profile, a consistent account-control projection, active Role/Level definitions and active Permission definitions. The standard catalog seeders also require a real, scoped `ActorContext`.

The first Owner therefore belongs to a separately controlled platform bootstrap operation. It is not an ordinary registration, Role assignment, JWT claim, environment-variable shortcut or public HTTP endpoint.

## Trust boundary

1. A platform operator authorizes a bootstrap outside the running API using an offline signing key.
2. The deployment pins the corresponding public verification key (or a small key ring) as a deployment trust anchor. The private key is never deployed to the API, container, repository, CI or application environment.
3. The operator issues a short-lived, single-use signed bootstrap envelope for an already existing and independently verified User identity.
4. A dedicated deployment-only bootstrap runner verifies the signature and envelope before it can request any mutation.
5. The runner must use a durable unique nonce receipt and a MongoDB transaction with majority write concern. The nonce receipt, initial Owner profile, standard catalogs, assignments, outbox events and bootstrap audit record must commit atomically.
6. The bootstrap path is disabled after successful initialization. It is never exposed as a normal application route.

## Signed envelope contract

The signed payload is canonical JSON with exactly these fields:

- `schemaVersion`: fixed supported version.
- `audience`: exact deployment/repository environment identifier; no wildcard audience.
- `subjectUserId`: the existing User identity to receive the first Owner profile.
- `keyId`: identifier of the pinned offline public key.
- `nonce`: cryptographically random, single-use identifier.
- `issuedAt` and `expiresAt`: UTC timestamps with a short maximum validity window.
- `catalogVersion`: exact immutable NPCC catalog version.
- `profile`: fixed literal `NPCC_OWNER_V1`; arbitrary Role, Level, Permission, Scope or capability payloads are forbidden.

The signature is Ed25519 over the canonical UTF-8 payload. Unknown fields, duplicate JSON keys, unsupported schema/catalog versions, malformed timestamps, oversized payloads and invalid signatures are rejected. The API must not accept a caller-supplied public key.

## Preconditions

Before mutation, the runner must prove:

- the signed audience matches the current deployment;
- the signature verifies under the pinned key identified by `keyId`;
- `issuedAt` is not unreasonably in the future and `expiresAt` has not passed;
- the envelope validity window is within the configured maximum;
- the nonce has never been consumed;
- the subject identity exists and is in an identity state eligible for bootstrap, verified through a trusted User-owned identity port;
- no prior bootstrap receipt exists and no active Owner appointment exists;
- MongoDB is a healthy replica set and transaction/write-concern requirements are satisfied;
- the immutable NPCC Role, Level and Permission catalog definitions do not conflict with persisted definitions.

The bootstrap runner does not create an identity or credentials. User remains the owner of identity, credentials, login orchestration and session/token lifecycle; Auth supplies OTP mechanics only. The runner provisions only PCC access-governance state.

## Fixed bootstrap transaction

The only allowed profile is `NPCC_OWNER_V1`. Its implementation is a versioned constant, not an input document. It performs:

1. Validate all preconditions and read the target identity.
2. Consume the nonce under a unique index and acquire the single-bootstrap guard.
3. Seed the immutable standard Role and Level catalog.
4. Seed the immutable `NPCC_STANDARD_PERMISSIONS` catalog using the dedicated `NPCCStandardPermissionCatalogSeeder`.
5. Create the first Owner's PCC registry/access profile.
6. Assign the canonical built-in Admin Role and canonical `admin.owner` Level.
7. Attach only the fixed, versioned Owner Permission Grants and separate Scope Management grants required by the NPCC Owner governance contract. No caller-defined code or scope is accepted.
8. Append aggregate/outbox and immutable bootstrap audit events, recording the deployment audience, subject, catalog version, key ID, nonce hash and correlation ID.
9. Commit with MongoDB transaction, snapshot read concern and majority write concern.

No Seller Role, SellerApplication state, commerce permission, bot authority, custom Role/Level or unrelated module grant is part of this bootstrap profile.

## Replay, concurrency and recovery

- A unique nonce index prevents replay; a unique global bootstrap guard prevents two concurrent first-Owner operations.
- A repeated request with the same signed envelope and committed receipt returns the existing result without repeating mutations.
- A repeated nonce with a different payload is a hard conflict.
- Unknown transaction commit results are resolved only by reading the durable receipt from the primary; absence of a committed receipt is not success.
- A failed or ambiguous transaction must never fall back to non-transactional partial writes.
- Recovery is operator-controlled and audited. There is no automatic second Owner creation or silent reset path.

## Required verification suite before enabling bootstrap

- Valid signature and exact audience succeeds once.
- Tampered payload, unknown key ID, invalid signature and unknown fields fail closed.
- Expired, future-issued and overlong-validity envelopes fail closed.
- Wrong subject, missing identity and ineligible identity fail closed.
- Existing Owner or prior bootstrap receipt blocks a second bootstrap.
- Replayed nonce and concurrent competing envelopes cannot create a second Owner.
- Catalog drift prevents bootstrap without overwriting existing definitions.
- Transaction abort, primary failover and unknown commit result are reconciled only from the durable receipt.
- Audit/outbox records and Owner assignments are committed atomically.
- The bootstrap runner is not registered as an HTTP controller or exposed through normal User registration.

## Phase boundary and operational status

The canonical NPCC Permission catalog and its guarded, idempotent seeder are part of PCCUsers Phase 4. The offline signing ceremony, deployment-specific identity verifier, nonce/receipt persistence adapter, transaction orchestration and production rehearsal are a separate **platform initialization and operational acceptance gate**.

Until that gate is implemented and independently rehearsed:

- no production Owner bootstrap is claimed;
- no automatic Permission catalog seeding is enabled;
- no `ENFORCE` authorization cutover is approved;
- no production readiness or release acceptance is implied.

This separation prevents the bootstrap root from being created by the very authorization system whose root it is intended to establish.
