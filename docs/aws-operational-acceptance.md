# AWS Platform: deployment and operational acceptance

> **O-API v0.32.0 development snapshot.** AWS integration code, IAM/CloudFormation baselines, and LocalStack tests exist, but this repository has not provisioned or accepted a real AWS account. No real KMS key, S3 bucket, IAM role, Object Lock retention, or regional replica is claimed as deployed.

This runbook is the controlled path from the LocalStack-tested AWS platform to a real AWS account. A successful CI run is not an operational acceptance result.

## Scope and safety

The independent platform provides:
- AWS KMS signing and envelope-encryption facades.
- S3 small-object operations and bounded streaming multipart uploads.
- A tenant STS credential-provider port with short-lived credential caching and tenant-tag isolation.
- A CloudFormation baseline for separate KMS keys, private versioned S3 storage, Object Lock Compliance retention, and a broker-trusted tenant ABAC role.
- A guarded real-account preflight script.

It does not connect EventAudit to AWS. No production account, role, bucket, key, cross-region replication, backup vault, or disaster-recovery topology is provisioned by CI.

**Important:** Object Lock Compliance retention is intentionally difficult to reverse. Confirm the account, bucket name, retention duration, legal requirements, and recovery plan before deploying the stack. A mistaken Compliance retention setting can prevent deletion for the full retention period.

## 1. Required deployment inputs

Prepare these values through your infrastructure/security process:
- Dedicated AWS account and target region.
- Globally unique S3 bucket name.
- Exact runtime role ARN for data-key and S3 encryption operations.
- Exact signing and verification role ARNs.
- Exact host identity-broker role ARN. This role must authenticate the user/tenant first and be the only principal allowed to issue tenantId session tags.
- Approved default Compliance retention in days.

Do not put access keys, session tokens, private keys, or customer data in Git, CI variables shared with untrusted jobs, or this repository. Prefer workload identity (EKS Pod Identity/IRSA, ECS task role, or EC2 instance profile).

## 2. Provision the baseline stack

**Do not run this section during the current preparation phase.** No AWS account connection or deployment is authorized yet.

When deployment is separately approved, use an authenticated deployment workstation or controlled deployment role. Require an explicit expected account ID, verify the caller identity in the same shell, and validate the template before creating a change set:

    set -euo pipefail
    : "${AWS_EXPECTED_ACCOUNT_ID:?Set the exact 12-digit target account ID}"
    [[ "$AWS_EXPECTED_ACCOUNT_ID" =~ ^[0-9]{12}$ ]]
    actual_account="$(aws sts get-caller-identity --query Account --output text)"
    [[ "$actual_account" == "$AWS_EXPECTED_ACCOUNT_ID" ]]
    aws cloudformation validate-template --template-body file://infra/aws/cloudformation/shared-aws-platform.json

Create a **non-executing** change set first; do not use a direct deploy command:

    aws cloudformation deploy --no-execute-changeset --template-file infra/aws/cloudformation/shared-aws-platform.json --stack-name o-api-shared-aws-platform --capabilities CAPABILITY_IAM --parameter-overrides BucketName="$AWS_S3_BUCKET" RuntimeRoleArn="$AWS_RUNTIME_ROLE_ARN" SigningRoleArn="$AWS_KMS_SIGNING_ROLE_ARN" VerificationRoleArn="$AWS_KMS_VERIFICATION_ROLE_ARN" TenantIdentityBrokerRoleArn="$AWS_IDENTITY_BROKER_ROLE_ARN" RetentionDays="$AWS_REQUIRED_RETENTION_DAYS"

Review the generated change set, including every replacement, deletion, IAM change, KMS key, bucket and retention setting. Execute it only in a separately approved step after confirming the account and region again. `RetentionDays` has no template default: the operator must deliberately supply the approved value. Compliance retention cannot be shortened after objects are protected.

After deployment, use the stack outputs TenantObjectAccessRoleArn and BucketName as the application configuration values tenantRoleArn and tenantBucketName. The module registers tenant credentials when tenantRoleArn is present and registers the tenant object-storage factory only when both values are present in AWS mode.

The KMS keys and Object Lock bucket use Retain deletion/update-replacement policies. Deleting or replacing the CloudFormation stack therefore does not delete those data-protection resources; inventory and retire them through a separate reviewed process.

The stack creates:
- One symmetric KMS key for envelope encryption and S3 SSE-KMS, with automatic key rotation enabled.
- One asymmetric ECC P-256 signing key. AWS automatic rotation does not apply to this asymmetric key; rotate it by a reviewed key-version rollover.
- One versioned, Object-Lock-enabled S3 bucket with default Compliance retention, SSE-KMS, Block Public Access, BucketOwnerEnforced ownership, and abort-incomplete-multipart lifecycle cleanup.
- One tenant object role trusted only by the configured identity broker. Its trust allows only the tenantId session tag and requires an opaque tnt_* value. Its S3 policy is scoped to tenants/{aws:PrincipalTag/tenantId}/...; it has no delete permission.

The identity broker's own IAM permissions must be reviewed separately. It needs sts:AssumeRole and sts:TagSession on the tenant role. The broker must derive the tenant ID from a verified authentication/authorization context; it must never forward a caller-supplied tenant ID or let the caller choose the role ARN or session tags.

## 3. Tenant STS credential-provider contract

AwsModule creates a private process-scoped STSClient. Configure the fixed tenant role ARN with tenantRoleArn; the module then registers AwsTenantRoleCredentialProvider and wires AssumeRoleCommand internally. Configure tenantBucketName as well to register AwsTenantObjectStorageFactory. The provider:
- Uses a fixed deployment-configured role ARN, not a request-provided role.
- Sends exactly one tenantId tag and marks it transitive.
- Uses a non-identifying SHA-256-derived session name.
- Bounds session duration to 15–60 minutes.
- Coalesces concurrent refreshes, refreshes before expiration, and bounds its in-memory LRU cache.
- Rejects malformed/untrusted tenant contexts and incomplete/near-expiry credentials.

Configure AwsModule with mode=aws, the target region, the stack's TenantObjectAccessRoleArn as tenantRoleArn, and the stack's BucketName as tenantBucketName. When registering AwsModule, provide a tenant identity resolver that reads the already-authenticated host context. The public factory exposes forCurrentTenant() and releaseCurrentTenant(); it does not accept a caller-supplied tenant ID. The resolver must never read tenant identity from request headers or bodies. The shared module does not authenticate tenants or decide authorization. The factory creates per-tenant S3 clients with the provider credentials, caches a bounded number of clients, evicts only idle entries, and closes clients after active operations complete. The tenant facade fixes the bucket, adds the tenant prefix to all keys, strips it from list results and exposes no delete operation. This separation avoids coupling the shared AWS platform to one authentication module.

## 4. S3 multipart contract

Use AwsS3MultipartService for large objects; keep AwsS3Service.putObject for small objects. Multipart behavior is deliberately bounded:
- Streaming AsyncIterable<Uint8Array> input; no whole-file buffering.
- 5 MiB minimum part size, 8 MiB default, 64 MiB maximum, at most 10,000 parts, and a 5 GiB facade limit.
- Sequential part upload (one in-flight part) to keep memory and concurrency bounded.
- The caller supplies expected length, a trusted base64 SHA-256 digest, and a stable operation id. The service independently hashes the stream and rejects length/digest mismatch before completion.
- Object metadata stores the digest and operation id. Existing objects are idempotent only when content type, length, whole-object SHA-256 and operation ID all match; any mismatch is a conflict.
- Failed pre-completion uploads attempt AbortMultipartUpload. Ambiguous completion is reconciled by HeadObject; if the outcome cannot be proven, the service returns an explicit unknown outcome rather than claiming failure or success.
- IAM needs s3:AbortMultipartUpload in addition to scoped s3:PutObject. It does not need object delete permission.

For files larger than 5 GiB, parallel part uploads, resumable upload sessions, or browser presigned uploads, define a separate contract and quota/admission policy first. Do not increase these bounds casually.

## 5. Zero-cost preparation path for a new account

The current target is a new AWS account with a zero-spend preference. Keep all validation local: run the Node contract suites and LocalStack integration in CI. Do not create KMS keys, S3 buckets, IAM roles, CloudFormation stacks, budgets, replication, or backup resources as part of this preparation. LocalStack is a local emulator and its success is not evidence of AWS billing, IAM, or Object Lock behavior.

A guaranteed zero-cost real-AWS test of this baseline is not available: the platform provisions two customer-managed KMS keys, and S3/Object Lock plus requests and storage may incur charges. Credits, if later available, are not the same as a zero-cost guarantee. Before any paid-plan upgrade or live resource creation, explicitly review current AWS pricing, set a low account spend limit and billing alerts, and obtain separate approval. Do not use the Compliance-locked baseline as a disposable test stack.

## 6. Local deterministic tests

No AWS account or paid resource is needed for these checks:

    pnpm run test:shared-aws-multipart
    pnpm run test:shared-aws-tenant-credentials
    pnpm run test:shared-aws-tenant-storage
    pnpm run test:shared-aws-tenant-storage-factory
    pnpm run test:shared-aws-infrastructure
    pnpm run test:shared-aws-iam-policy
    pnpm run test:shared-aws-localstack

CI runs the unit/contract tests and LocalStack KMS/S3 integration. These tests do not prove AWS IAM evaluation, KMS key policy correctness, Compliance retention enforcement, account quotas, regional outages, or recovery from a real network partition.

## 7. Real-account operational acceptance

Only run the preflight after the stack is deployed and the operator has verified the account and resources. The script requires the exact expected 12-digit account ID and stops before resource inspection if STS reports a different account. The script refuses to run unless AWS_OPERATIONAL_ACCEPTANCE=1 is explicitly set.

Required environment variables are non-secret identifiers:
- AWS_EXPECTED_ACCOUNT_ID (exact 12-digit account ID; the preflight refuses any different caller account)
- AWS_REGION
- AWS_S3_BUCKET
- AWS_KMS_DATA_KEY_ARN
- AWS_KMS_SIGNING_KEY_ARN
- AWS_KMS_SIGNING_ROLE_ARN
- AWS_KMS_VERIFICATION_ROLE_ARN
- AWS_RUNTIME_ROLE_ARN
- AWS_TENANT_OBJECT_ROLE_ARN
- AWS_IDENTITY_BROKER_ROLE_ARN
- AWS_REQUIRED_RETENTION_DAYS

Then:

    AWS_OPERATIONAL_ACCEPTANCE=1 bash scripts/aws-operational-acceptance.sh

Optional IAM simulation requires the caller to have iam:SimulatePrincipalPolicy:

    AWS_OPERATIONAL_ACCEPTANCE=1 AWS_RUN_IAM_SIMULATION=1       bash scripts/aws-operational-acceptance.sh

Optional read-only cross-region preflight checks require the destination bucket and regional key to exist and the source replication configuration to be enabled. Set the three destination identifiers and run:

    AWS_OPERATIONAL_ACCEPTANCE=1 \
    AWS_RUN_CROSS_REGION_DR_CHECK=1 \
    AWS_DR_REPLICA_REGION="$AWS_DR_REPLICA_REGION" \
    AWS_DR_REPLICA_BUCKET="$AWS_DR_REPLICA_BUCKET" \
    AWS_DR_REPLICA_KMS_KEY_ARN="$AWS_DR_REPLICA_KMS_KEY_ARN" \
    bash scripts/aws-operational-acceptance.sh

The cross-region preflight is read-only. It verifies that the destination region differs from the source, the bucket and KMS key are in the configured destination region, destination versioning/Object Lock/SSE-KMS/public-access/ownership controls are present, the retention matches the approved value, and the source rule has the expected tenant prefix, destination key, delete-marker policy and replication metrics.

The preflight checks caller account, KMS key states/usages and symmetric-key rotation, S3 versioning, Object Lock Compliance retention, SSE-KMS key selection, Block Public Access, bucket ownership, non-public bucket policy, TLS denial, and the tenant role's broker/tag trust. Optional `AWS_RUN_LIVE_TENANT_STS=1` assumes the tenant role with the opaque `tenantId` tag and performs a read-only `ListObjectVersions` probe; run it only with credentials for the configured identity-broker role. It writes no data. Optional `AWS_RUN_IAM_SIMULATION=1` checks tagged tenant object write/multipart abort, denied object delete, allowed data-key generation/decryption only through the exact S3 bucket-key encryption context, and denied direct KMS use without S3, wrong-bucket encryption context, direct encryption and key administration.

## 8. Acceptance still required after preflight

A passing preflight is necessary but insufficient. Record evidence for each of these separately:
1. Exercise real KMS Sign/Verify, Encrypt/Decrypt, GenerateDataKey and key disable/re-enable behavior with the exact runtime roles.
2. Test signing-key rollover: publish the new public key, verify records signed by the previous key, and prove rollback procedure.
3. Test real S3 conditional writes, multipart upload/abort, ambiguous completion recovery, version reads, and checksum mismatch handling.
4. Verify positive and negative IAM authorization with the real runtime and tenant roles; run IAM Access Analyzer and review CloudTrail STS/KMS/S3 data events.
5. Test real throttling, denied access, endpoint/network loss, credential expiration/refresh, and service recovery.
6. Execute backup/restore and account-recovery drills. Define cross-region replication and disaster-recovery objectives before claiming regional resilience.
7. Review Object Lock Compliance duration and deletion/legal-hold procedures with the responsible data owner.

No real-account acceptance, fault-injection, backup/restore, or regional DR result is claimed until those activities have actually been run and recorded.


## 9. Optional cross-region recovery copy

Cross-region replication is prepared as an opt-in infrastructure capability. It is **not enabled by default**, does not run in LocalStack CI, and does not by itself provide automatic application failover.

### Deployment order

1. Deploy/update the source-region `shared-aws-platform.json` stack with `EnableCrossRegionReplication=false`. This creates the source bucket, source KMS key, and the fixed `OApiS3ReplicationRole` with no replication permissions attached.
2. In the destination region, deploy `infra/aws/cloudformation/shared-aws-platform-replica.json` with a unique `ReplicaBucketName`, the source `SourceAccountId`, and the approved `RetentionDays`. The source replication role must already exist because the destination KMS key policy names that exact role.
3. Review the destination stack outputs and confirm the destination bucket has versioning, Object Lock Compliance, SSE-KMS, Block Public Access, BucketOwnerEnforced ownership, and TLS-only access.
4. Update the source stack with `EnableCrossRegionReplication=true`, `ReplicationDestinationRegion`, `ReplicationDestinationBucketArn`, and `ReplicationDestinationKmsKeyArn`. The destination region must differ from the source region. This attaches the scoped replication policy to the source role and enables S3 Replication Time Control and replication metrics. The deployment identity must have `iam:PassRole` permission for `OApiS3ReplicationRole`; grant it only to the controlled infrastructure deployment principal. Verify the destination region is different before submitting the update.
5. Verify the source bucket replication configuration and CloudWatch replication metrics before relying on the replica. Record the source/destination regions, bucket ARNs, KMS key ARNs, retention duration, and the change approval.

### Replication and recovery semantics

- Only `tenants/` objects encrypted with SSE-KMS are selected.
- The destination uses its own regional symmetric KMS key; the source replication role can decrypt only through source-region S3 and encrypt only through destination-region S3 with the exact bucket encryption context.
- Object versions and Object Lock retention/legal-hold metadata are replicated. The destination bucket is independently versioned and Object-Lock-enabled with Compliance default retention.
- Delete-marker replication is disabled intentionally. A source-side delete does not remove the recovery copy. Do not add delete replication without a separately approved retention and recovery design.
- The replication role has no object delete or replication-delete permission. Its policy is attached only when replication is explicitly enabled.
- S3 Replication Time Control and its 15-minute metrics threshold provide observability; they are not a promise that every object is immediately available in the destination. Monitor failed, pending, and threshold-breached replication events and alert on sustained lag.

### Disaster-recovery limitations

This is a one-way, asynchronous recovery copy, not active-active storage and not automatic failover. Replication adds destination storage, KMS, request, replication-monitoring and inter-region transfer charges; keep it disabled until the account, budget, region pair and retention costs are approved. No replica stack or AWS resource is deployed by CI. Application cutover still requires an approved runbook to:
- stop or fence source writers and establish a recovery point;
- measure replication status and identify objects not yet replicated;
- authorize destination-region runtime roles and KMS access;
- switch application configuration/traffic to the destination bucket and region;
- validate read/write behavior and audit evidence before reopening writes;
- define a separate reverse-replication/reconciliation plan before returning to the source region.

Do not claim an RPO/RTO until a real-account exercise measures it. Test object version recovery, KMS access, retention/legal-hold behavior, incomplete multipart cleanup, IAM isolation, and application cutover with real AWS resources. The CloudFormation templates and deterministic contract tests validate configuration intent only; they do not prove AWS replication behavior or regional disaster recovery.
