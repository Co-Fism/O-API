# AWS IAM policy templates

These templates are deliberately separate from application code. They are least-privilege starting points for deployment review, not automatically attached policies and not proof that an AWS account is configured securely.

## Placeholders

Replace `${KMS_KEY_ARN}` with one exact KMS key ARN and `${BUCKET_NAME}` with one exact bucket name. Do not replace either with `*`.

## Role separation

- `kms-signing-runtime`: signing only; no key creation, policy mutation, disablement, or deletion.
- `kms-verification-runtime`: public-key retrieval and signature verification.
- `kms-envelope-encryption-runtime`: symmetric encrypt/decrypt and data-key operations for one key.
- `s3-tenant-object-writer`: tenant-prefix writes and retention only; no read or delete.
- `s3-tenant-object-reader`: tenant-prefix version listing, reads, and retention inspection only.
- `s3-bucket-administrator`: bucket configuration only; keep it out of API runtime roles.

## SaaS tenant isolation requirements

The S3 policies use `aws:PrincipalTag/tenantId` in object resources and prefix conditions. They work only when each request uses an AWS principal/session carrying a trusted `tenantId` principal tag.

That tag MUST be issued by a trusted identity boundary (for example, a controlled STS AssumeRole session-tag flow) after tenant authentication and authorization. Never derive it from an untrusted request header/body or allow tenant callers to choose their own session tags. The current Shared/Aws SDK module uses the workload's default credential provider chain and does not itself create per-tenant STS sessions. Until the host authentication boundary supplies that trusted isolation, these tenant policies must not be treated as an active tenant-isolation guarantee.

The templates intentionally omit role trust policies because the correct trust principal and session-tag permissions depend on the deployment identity provider (EKS, ECS, EC2, or a dedicated identity broker). The trust policy must restrict `sts:AssumeRole` and `sts:TagSession` to that trusted principal and constrain allowed tag keys/values.

## Deployment review

Before attaching policies:
1. Substitute exact resources and inspect the rendered policy.
2. Ensure the KMS key policy also permits only the intended runtime roles.
3. Configure S3 Block Public Access, bucket-owner-enforced ownership, TLS-only bucket policy, SSE-KMS default encryption, versioning, and Object Lock/default retention where required.
4. Use IAM Access Analyzer and test positive and negative cases with the actual runtime roles.
5. Keep bucket administration and break-glass access separate from application workloads.

No runtime policy grants `s3:DeleteObject`, `s3:DeleteObjectVersion`, KMS key administration, or wildcard resources.
