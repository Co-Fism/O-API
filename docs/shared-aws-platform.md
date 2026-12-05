# Shared AWS Platform

> **Major shared infrastructure focus — O-API v0.32.0 development snapshot.** The code provides an independent AWS integration boundary; it does not mean AWS resources have been provisioned in a real account.

## Scope and dependency direction

`src/Shared/Aws` is the shared AWS application boundary for the platform. It owns SDK clients, credential resolution, request deadlines, error normalization, and KMS/S3/STS operations. Domain modules must depend on exported service facades, not construct AWS SDK clients or import AWS SDK commands directly.

The AWS module is deliberately independent of EventAudit. Audit-specific signing policy, checkpoint formats, retention semantics, and delivery workflows remain outside this package. The separate `SharedAuditAwsCompositionModule` composes the KMS and S3 facades with EventAudit. In the root application this composition is opt-in and is loaded only when `AUDIT_AWS_ENABLED=true`; it is not silently active by default.

## Implemented AWS capabilities

The shared facades currently include KMS asymmetric signing/verification and symmetric encryption/data-key operations; S3 checksum-aware object operations, conditional writes, version/retention inspection and bounded multipart upload; and STS AssumeRole credential resolution for trusted tenant contexts. The tenant object-storage factory fixes the configured bucket and tenant prefix and is registered only when the required tenant role and bucket are configured in AWS mode.

These are reusable infrastructure primitives. The module does not authenticate application users, create a tenant control plane, decide tenant authorization, or provide billing/subscription management.

## Runtime identity and SaaS tenant boundaries

- Production mode uses the AWS SDK default credential provider chain. Prefer workload identity (EKS IRSA/EKS Pod Identity, ECS task role, or EC2 instance profile); do not place long-lived access keys in application configuration, source control, images, or tenant records.
- LocalStack mode is explicit, accepts only loopback/local endpoints, and uses disposable test credentials. Configuration validation rejects `mode: 'localstack'` whenever `NODE_ENV=production`; there is no automatic fallback from AWS to LocalStack. Production mode rejects custom endpoints and uses the AWS SDK default workload-identity credential chain.
- The AWS account and workload identity are infrastructure-scoped, not selected from an untrusted request parameter.
- Tenant identity must come from the authenticated, authorization-checked request context. Never accept an arbitrary tenant ID, bucket, key prefix, role ARN, or AWS credential from the client.
- For multi-tenant object storage, use a tenant namespace such as `tenants/{opaqueTenantId}/...`. Enforce the namespace in a trusted application boundary and, for stronger isolation, use STS session tags/ABAC or separate workload roles and policies per isolation tier. The generic S3 service is a low-level infrastructure primitive; it does not itself authenticate tenant identity or authorize a tenant to a prefix.
- Do not share a single unrestricted IAM principal with untrusted tenant workloads. Separate API runtime, signing, checkpoint/object reader, deployment/provisioning, and break-glass administration identities.

## Recommended IAM separation

### Runtime KMS signer
Allow only the required operations on explicitly selected key ARNs:
- `kms:Sign`
- `kms:DescribeKey`

Add `kms:GetPublicKey` and `kms:Verify` only to workloads that need verification. Do not grant runtime roles `kms:CreateKey`, `kms:PutKeyPolicy`, `kms:DisableKey`, `kms:ScheduleKeyDeletion`, or wildcard key resources.

### S3 application writer
Grant bucket-scoped `s3:PutObject` only for the required object namespace. Add `s3:AbortMultipartUpload` only if multipart uploads are introduced. Do not grant `s3:DeleteObject` or `s3:DeleteObjectVersion` to ordinary application writers.

### S3 reader/verifier
Use a separate read identity. Grant only the required `s3:ListBucketVersions` on the bucket (with a constrained prefix condition), and `s3:GetObjectVersion` / `s3:GetObjectRetention` on the relevant object ARN namespace. Add `s3:GetObject` only if current-version reads are required.

### Bucket administrator
Provisioning permissions belong to a separate deployment identity, not the API runtime. That identity configures versioning, Object Lock, default retention, encryption, public-access blocks, bucket policy, lifecycle, and logging. Do not give these permissions to application pods.

## Required S3 bucket posture for sensitive data

- Block all public access and disable ACL-based ownership; use bucket-owner-enforced object ownership.
- Enforce TLS with a bucket policy that denies insecure transport.
- Enable versioning and, where immutable retention is required, Object Lock with Compliance mode and an explicitly reviewed default retention period.
- Require SSE-KMS encryption with a dedicated key and constrain the key policy to the intended workload roles.
- Enable access logging or CloudTrail data events according to the deployment's audit requirements.
- Keep bucket administration and object deletion separate from runtime roles. Compliance retention cannot be shortened by an ordinary writer.

## KMS capabilities\n\nThe shared KMS facade supports asymmetric signing/verification and public-key metadata, symmetric Encrypt/Decrypt, and GenerateDataKey / GenerateDataKeyWithoutPlaintext for envelope-encryption workflows. Encryption context is bounded and normalized before requests. Context values are visible to AWS services and may appear in audit trails; never put secrets, credentials, personal data, or customer payloads in encryption context. Plaintext data keys are returned only to the caller; callers must keep them in memory only as long as required and overwrite their byte buffers when finished. KMS key creation, key-policy mutation, disabling, and deletion are intentionally provisioning/administrative operations and are not exposed by the runtime facade.\n\n## Operational behavior and limits

- SDK clients use the default credential chain in AWS mode; static credentials are not accepted by this module.
- Requests use bounded SDK retries and an abortable request deadline. Retryability is normalized into safe error categories; provider messages are not returned to callers.
- S3 writes calculate and send SHA-256 checksums; caller-supplied checksums are verified before transmission. Reads request S3 checksums and verify full-object SHA-256 before returning bytes. Multipart composite checksums are surfaced but are not incorrectly treated as full-object digests.
- Conditional writes using `If-None-Match: *` reconcile transient/ambiguous outcomes by checking the stored object's checksum and length. Identical content is treated as idempotent success; different content is rejected as a conflict. Without conditional writes, callers must not assume a timed-out write failed.
- S3 object reads are bounded (5 MiB default, 20 MiB hard maximum). This is an intentionally small-object API, not a multipart/large-file transfer abstraction.
- Destructive S3 calls are disabled by default. Enabling them is an explicit deployment decision and must still be constrained by IAM.
- LocalStack integration covers KMS asymmetric sign/verify and S3 versioned-object round trips. It does not prove AWS IAM evaluation, production KMS key policy, S3 Object Lock Compliance enforcement, regional failover, or real AWS service quotas.

## Deployment acceptance gates (not yet claimed)

Before production use, provision and review real AWS resources and policies; test with the actual workload roles; validate KMS key spec/usage and rotation; verify S3 versioning, Object Lock Compliance and default retention in AWS; exercise throttling, network partition, ambiguous writes and recovery; and document backup, incident response, key disablement, account recovery, and regional disaster recovery. LocalStack is a deterministic development/test dependency, not a substitute for these acceptance gates.

## Tenant STS credential isolation

AwsTenantRoleCredentialProvider is the shared credential-provider port for tenant-scoped AWS access. It accepts only a trusted host context marked as verified-auth-context and a deployment-fixed role ARN. The STS SDK adapter is wired inside AwsModule; callers never provide an STS operation or role ARN. It emits only the opaque tenantId session tag, uses a hash-derived non-identifying session name, bounds sessions to 15–60 minutes, coalesces concurrent refreshes, caps concurrent AssumeRole calls, applies an abortable request deadline, and uses a bounded in-memory LRU cache.

AwsModule creates and lifecycle-manages a private AWS SDK STSClient. When tenantRoleArn is configured, it registers AwsTenantRoleCredentialProvider using AssumeRoleCommand and the same workload credential chain; when tenantBucketName is also configured in AWS mode, it registers AwsTenantObjectStorageFactory. AwsModule.register requires a host-supplied tenant identity resolver whenever tenantRoleArn and tenantBucketName are configured. The factory exposes forCurrentTenant() and releaseCurrentTenant(); callers cannot pass a tenant ID or role ARN. The resolver must read only the already-authenticated host context (for example, trusted request-scoped/AsyncLocalStorage state), never request headers or bodies. The factory creates per-tenant S3 clients with short-lived STS credentials, caches them within a bounded LRU, and evicts only idle clients. Each client is wrapped by AwsTenantObjectStorageService, which fixes the bucket, prefixes every key with tenants/{tenantId}/, strips the tenant prefix from listing results, and exposes no delete method. A request body/header tenant ID, role ARN, or session-tag list is never a valid source of identity. The CloudFormation baseline creates a role trusted only by the configured identity broker and constrains tag keys to tenantId and values to the opaque tnt_* namespace. The broker must still verify that the authenticated principal is entitled to the tenant before issuing the tag.

## Bounded multipart S3 uploads

AwsS3MultipartService provides streaming multipart uploads separately from the small-object AwsS3Service facade. It keeps one bounded part buffer and one UploadPart request in flight, with a 5 MiB minimum, 8 MiB default, 64 MiB maximum part size, 10,000-part ceiling, and 5 GiB total object ceiling. It validates exact stream length and a caller-supplied trusted whole-object SHA-256 before completion. The digest and stable operation ID are recorded as object metadata so a timed-out completion can be reconciled through HeadObject.

The service uses conditional completion to avoid overwriting an existing object. Identical metadata and length are idempotent; an existing different operation is a conflict. If completion outcome cannot be proven, it returns an explicit transient/unknown result. Failed pre-completion transfers attempt AbortMultipartUpload. Multipart writer roles therefore need s3:AbortMultipartUpload, but do not need object deletion. Larger files, parallel part uploads, resumable sessions, and presigned browser uploads require a separate admission/quota design and are not enabled by this facade.

## Provisioning and real-account acceptance

infra/aws/cloudformation/shared-aws-platform.json is the reviewed starting template for two separate KMS keys, a private versioned SSE-KMS S3 bucket with Object Lock Compliance default retention, Block Public Access, BucketOwnerEnforced ownership, TLS-only bucket policy, and a tenant ABAC role trusted by a single configured identity broker. The symmetric data key enables automatic rotation; the asymmetric signing key requires an explicit key-version rollover procedure.

See [AWS deployment and operational acceptance](aws-operational-acceptance.md) for deployment inputs, role boundaries, the opt-in live-account preflight, and the remaining real AWS acceptance evidence. The preflight is not a substitute for IAM Access Analyzer, real failure injection, backup/restore, or regional DR exercises. None of those live-account gates is claimed as completed by LocalStack or CI.



## Optional cross-region recovery copy

The source CloudFormation baseline supports opt-in S3 cross-region replication. It is disabled by default. Deploy the source stack once to create its fixed, initially unprivileged replication role; deploy `shared-aws-platform-replica.json` in a distinct destination region; then explicitly enable replication on the source stack with the destination bucket and regional KMS key ARNs.

Only SSE-KMS encrypted objects under `tenants/` are replicated. The destination has its own KMS key, versioning, Object Lock Compliance, private access controls and TLS-only bucket policy. Replication Time Control and 15-minute metrics are configured. Delete-marker replication and delete permissions are intentionally absent so source deletion cannot erase the recovery copy.

This is an asynchronous one-way recovery copy, not automatic failover or active-active storage. No RPO/RTO is claimed until a real AWS recovery exercise is completed. Follow [the deployment and operational acceptance runbook](aws-operational-acceptance.md#8-optional-cross-region-recovery-copy) before enabling it.
