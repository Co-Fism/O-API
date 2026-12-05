# Shared AWS Platform

## Scope and dependency direction

`src/Shared/Aws` is the provider-neutral application boundary for AWS infrastructure used by the platform. It owns SDK clients, credential resolution, request deadlines, error normalization, and generic KMS/S3 operations. Domain modules must depend on the exported services, not construct AWS SDK clients or import AWS SDK commands directly.

The AWS module is deliberately independent of EventAudit. Audit-specific signing policy, checkpoint formats, retention semantics, and delivery workflows remain outside this package and are not wired here.

## Runtime identity and SaaS tenant boundaries

- Production mode uses the AWS SDK default credential provider chain. Prefer workload identity (EKS IRSA/EKS Pod Identity, ECS task role, or EC2 instance profile); do not place long-lived access keys in application configuration, source control, images, or tenant records.
- LocalStack mode is explicit, accepts only loopback/local endpoints, and uses disposable test credentials. It must never be enabled in production.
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
