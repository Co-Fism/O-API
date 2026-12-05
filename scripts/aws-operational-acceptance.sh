#!/usr/bin/env bash
set -euo pipefail

: "${AWS_EXPECTED_ACCOUNT_ID:?AWS_EXPECTED_ACCOUNT_ID is required; set the exact 12-digit target account ID}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${AWS_S3_BUCKET:?AWS_S3_BUCKET is required}"
: "${AWS_KMS_DATA_KEY_ARN:?AWS_KMS_DATA_KEY_ARN is required}"
: "${AWS_KMS_SIGNING_KEY_ARN:?AWS_KMS_SIGNING_KEY_ARN is required}"
: "${AWS_KMS_SIGNING_ROLE_ARN:?AWS_KMS_SIGNING_ROLE_ARN is required}"
: "${AWS_KMS_VERIFICATION_ROLE_ARN:?AWS_KMS_VERIFICATION_ROLE_ARN is required}"
: "${AWS_RUNTIME_ROLE_ARN:?AWS_RUNTIME_ROLE_ARN is required}"
: "${AWS_TENANT_OBJECT_ROLE_ARN:?AWS_TENANT_OBJECT_ROLE_ARN is required}"
: "${AWS_IDENTITY_BROKER_ROLE_ARN:?AWS_IDENTITY_BROKER_ROLE_ARN is required}"
: "${AWS_REQUIRED_RETENTION_DAYS:?AWS_REQUIRED_RETENTION_DAYS is required}"

if [[ "${AWS_OPERATIONAL_ACCEPTANCE:-}" != "1" ]]; then
  echo "Refusing live AWS checks: set AWS_OPERATIONAL_ACCEPTANCE=1 after reviewing the target account and resources." >&2
  exit 2
fi
fail() { echo "FAIL: $1" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$1"; }

[[ "$AWS_EXPECTED_ACCOUNT_ID" =~ ^[0-9]{12}$ ]] || fail "AWS_EXPECTED_ACCOUNT_ID must be exactly 12 digits"
[[ "$AWS_REGION" =~ ^[a-z]{2}(-[a-z0-9]+)+-[0-9]+$ ]] || fail "AWS_REGION format is invalid"
[[ "$AWS_REQUIRED_RETENTION_DAYS" =~ ^[0-9]{1,4}$ ]] || fail "AWS_REQUIRED_RETENTION_DAYS must be a positive integer"
(( AWS_REQUIRED_RETENTION_DAYS >= 1 && AWS_REQUIRED_RETENTION_DAYS <= 3650 )) || fail "AWS_REQUIRED_RETENTION_DAYS is outside the supported range"

for tool in aws jq; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing required executable: $tool" >&2; exit 2; }
done

account_id="$(aws sts get-caller-identity --query Account --output text)"
[[ "$account_id" =~ ^[0-9]{12}$ ]] || fail "AWS caller identity could not be verified"
[[ "$account_id" == "$AWS_EXPECTED_ACCOUNT_ID" ]] || fail "AWS caller account does not match AWS_EXPECTED_ACCOUNT_ID; refusing to inspect the wrong account"
printf 'AWS account: %s\nRegion: %s\n' "$account_id" "$AWS_REGION"
IFS=: read -r _ key_partition key_service key_region key_account _ <<<"$AWS_KMS_DATA_KEY_ARN"
[[ "$key_service" == "kms" && "$key_region" == "$AWS_REGION" && "$key_account" =~ ^[0-9]{12}$ ]] || fail "Data key ARN partition, service, account or region is invalid"

data_key="$(aws kms describe-key --key-id "$AWS_KMS_DATA_KEY_ARN" --query KeyMetadata --output json)"
[[ "$(jq -r '.KeyState' <<<"$data_key")" == "Enabled" ]] || fail "Data key is not enabled"
[[ "$(jq -r '.KeyUsage' <<<"$data_key")" == "ENCRYPT_DECRYPT" ]] || fail "Data key usage is not ENCRYPT_DECRYPT"
[[ "$(jq -r '.KeySpec' <<<"$data_key")" == "SYMMETRIC_DEFAULT" ]] || fail "Data key spec is not SYMMETRIC_DEFAULT"
rotation="$(aws kms get-key-rotation-status --key-id "$AWS_KMS_DATA_KEY_ARN" --query KeyRotationEnabled --output text)"
[[ "$rotation" == "True" || "$rotation" == "true" ]] || fail "Automatic rotation is not enabled for the symmetric data key"
pass "KMS data key enabled, symmetric and automatic rotation enabled"
data_key_policy="$(aws kms get-key-policy --key-id "$AWS_KMS_DATA_KEY_ARN" --policy-name default --query Policy --output text)"
jq -e --arg runtime "$AWS_RUNTIME_ROLE_ARN" '[.Statement[] | select(.Principal.AWS == $runtime)] | length >= 1' <<<"$data_key_policy" >/dev/null || fail "Data key policy does not explicitly scope the configured runtime role"
partition="$key_partition"
expected_bucket_arn="arn:${partition}:s3:::${AWS_S3_BUCKET}"
jq -e --arg bucket "$expected_bucket_arn" --arg region "$AWS_REGION" --arg account "$key_account" '
  [.Statement[] | select(
    .Sid == "AllowS3ViaDedicatedBucket" and
    .Condition.StringEquals["kms:CallerAccount"] == $account and
    .Condition.StringLike["kms:EncryptionContext:aws:s3:arn"] == $bucket and
    (.Condition.StringLike["kms:ViaService"] | startswith("s3." + $region + "."))
  )] | length == 1
' <<<"$data_key_policy" >/dev/null || fail "Data key policy does not bind S3 use to this account, region and exact bucket-key context"


signing_key="$(aws kms describe-key --key-id "$AWS_KMS_SIGNING_KEY_ARN" --query KeyMetadata --output json)"
[[ "$(jq -r '.KeyState' <<<"$signing_key")" == "Enabled" ]] || fail "Signing key is not enabled"
[[ "$(jq -r '.KeyUsage' <<<"$signing_key")" == "SIGN_VERIFY" ]] || fail "Signing key usage is not SIGN_VERIFY"
[[ "$(jq -r '.KeySpec' <<<"$signing_key")" == "ECC_NIST_P256" ]] || fail "Signing key spec is not ECC_NIST_P256"
aws kms get-public-key --key-id "$AWS_KMS_SIGNING_KEY_ARN" >/dev/null
pass "Asymmetric signing key metadata and public-key access verified"
signing_policy="$(aws kms get-key-policy --key-id "$AWS_KMS_SIGNING_KEY_ARN" --policy-name default --query Policy --output text)"
jq -e --arg signer "$AWS_KMS_SIGNING_ROLE_ARN" --arg verifier "$AWS_KMS_VERIFICATION_ROLE_ARN" '
  ([.Statement[] | select(.Principal.AWS == $signer and (([.Action] | flatten) | index("kms:Sign")) != null)] | length >= 1) and
  ([.Statement[] | select(.Principal.AWS == $verifier and (([.Action] | flatten) | index("kms:Verify")) != null)] | length >= 1)
' <<<"$signing_policy" >/dev/null || fail "Signing key policy does not separate the configured signer and verifier roles"

versioning="$(aws s3api get-bucket-versioning --bucket "$AWS_S3_BUCKET" --output json)"
[[ "$(jq -r '.Status' <<<"$versioning")" == "Enabled" ]] || fail "S3 versioning is not enabled"
lock="$(aws s3api get-object-lock-configuration --bucket "$AWS_S3_BUCKET" --output json)"
[[ "$(jq -r '.ObjectLockConfiguration.ObjectLockEnabled' <<<"$lock")" == "Enabled" ]] || fail "S3 Object Lock is not enabled"
[[ "$(jq -r '.ObjectLockConfiguration.Rule.DefaultRetention.Mode' <<<"$lock")" == "COMPLIANCE" ]] || fail "Default Object Lock mode is not COMPLIANCE"
retention="$(jq -r '.ObjectLockConfiguration.Rule.DefaultRetention.Days // 0' <<<"$lock")"
(( retention >= AWS_REQUIRED_RETENTION_DAYS )) || fail "S3 default Compliance retention is below the approved minimum"

encryption="$(aws s3api get-bucket-encryption --bucket "$AWS_S3_BUCKET" --output json)"
[[ "$(jq -r '.ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault.SSEAlgorithm' <<<"$encryption")" == "aws:kms" ]] || fail "S3 default encryption is not SSE-KMS"
configured_key="$(jq -r '.ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault.KMSMasterKeyID' <<<"$encryption")"
[[ "$configured_key" == "$AWS_KMS_DATA_KEY_ARN" ]] || fail "S3 default encryption references an unexpected KMS key"
[[ "$(jq -r '.ServerSideEncryptionConfiguration.Rules[0].BucketKeyEnabled' <<<"$encryption")" == "true" ]] || fail "S3 Bucket Keys are not enabled"

public_access="$(aws s3api get-public-access-block --bucket "$AWS_S3_BUCKET" --output json)"
jq -e '.PublicAccessBlockConfiguration | .BlockPublicAcls == true and .IgnorePublicAcls == true and .BlockPublicPolicy == true and .RestrictPublicBuckets == true' <<<"$public_access" >/dev/null || fail "S3 public access block is incomplete"
ownership="$(aws s3api get-bucket-ownership-controls --bucket "$AWS_S3_BUCKET" --output json)"
[[ "$(jq -r '.OwnershipControls.Rules[0].ObjectOwnership' <<<"$ownership")" == "BucketOwnerEnforced" ]] || fail "S3 ownership is not BucketOwnerEnforced"
policy_status="$(aws s3api get-bucket-policy-status --bucket "$AWS_S3_BUCKET" --query PolicyStatus.IsPublic --output text)"
[[ "$policy_status" == "False" || "$policy_status" == "false" ]] || fail "S3 bucket policy is public"
bucket_policy="$(aws s3api get-bucket-policy --bucket "$AWS_S3_BUCKET" --query Policy --output text)"
jq -e '[.Statement[] | select(.Effect == "Deny" and .Condition.Bool["aws:SecureTransport"] == "false")] | length >= 1' <<<"$bucket_policy" >/dev/null || fail "S3 bucket policy does not contain a TLS-only Deny"
jq -e --arg key "$AWS_KMS_DATA_KEY_ARN" '
  ([.Statement[] | select(.Sid == "DenyNonKmsEncryption" and .Condition.StringNotEquals["s3:x-amz-server-side-encryption"] == "aws:kms" and .Condition.Null["s3:x-amz-server-side-encryption"] == "false")] | length == 1) and
  ([.Statement[] | select(.Sid == "DenyWrongKmsKey" and .Condition.StringNotEquals["s3:x-amz-server-side-encryption-aws-kms-key-id"] == $key)] | length == 1) and
  ([.Statement[] | select(.Sid == "DenyKmsWithoutKeyId" and .Condition.StringEquals["s3:x-amz-server-side-encryption"] == "aws:kms" and .Condition.Null["s3:x-amz-server-side-encryption-aws-kms-key-id"] == "true")] | length == 1) and
  ([.Statement[] | select(.Sid == "DenySseCustomerEncryption" and .Condition.Null["s3:x-amz-server-side-encryption-customer-algorithm"] == "false")] | length == 1)
' <<<"$bucket_policy" >/dev/null || fail "S3 bucket policy does not prevent SSE-KMS downgrade, wrong KMS key or SSE-C"
pass "S3 versioning, Compliance retention, SSE-KMS, public-access block, ownership and TLS policy verified"

tenant_role_name="${AWS_TENANT_OBJECT_ROLE_ARN##*/}"
trust_policy="$(aws iam get-role --role-name "$tenant_role_name" --query Role.AssumeRolePolicyDocument --output json)"
jq -e --arg broker "$AWS_IDENTITY_BROKER_ROLE_ARN" '
  [.Statement[] | select(
    .Principal.AWS == $broker and
    (([.Action] | flatten) | index("sts:AssumeRole")) != null and
    (([.Action] | flatten) | index("sts:TagSession")) != null and
    .Condition.StringLike["aws:RequestTag/tenantId"] == "tnt_*" and
    .Condition["ForAllValues:StringEquals"]["aws:TagKeys"] == ["tenantId"]
  )] | length == 1
' <<<"$trust_policy" >/dev/null || fail "Tenant role trust does not restrict AssumeRole/TagSession to the configured broker and tenantId tag"
pass "Tenant STS trust is restricted to the configured identity broker and opaque tenantId session tag"

if [[ "${AWS_RUN_LIVE_TENANT_STS:-0}" == "1" ]]; then
  assumed_role="$(aws sts assume-role \
    --role-arn "$AWS_TENANT_OBJECT_ROLE_ARN" \
    --role-session-name oapi-acceptance-probe \
    --duration-seconds 900 \
    --tags Key=tenantId,Value=tnt_acceptanceprobe \
    --transitive-tag-keys tenantId \
    --output json)"
  assumed_access_key="$(jq -r '.Credentials.AccessKeyId' <<<"$assumed_role")"
  assumed_secret_key="$(jq -r '.Credentials.SecretAccessKey' <<<"$assumed_role")"
  assumed_session_token="$(jq -r '.Credentials.SessionToken' <<<"$assumed_role")"
  [[ -n "$assumed_access_key" && -n "$assumed_secret_key" && -n "$assumed_session_token" ]] || fail "STS AssumeRole did not return temporary credentials"
  assumed_arn="$(AWS_ACCESS_KEY_ID="$assumed_access_key" AWS_SECRET_ACCESS_KEY="$assumed_secret_key" AWS_SESSION_TOKEN="$assumed_session_token" aws sts get-caller-identity --query Arn --output text)"
  [[ "$assumed_arn" == *":assumed-role/"*"/oapi-acceptance-probe" ]] || fail "Assumed credentials do not identify the tenant object role"
  AWS_ACCESS_KEY_ID="$assumed_access_key" AWS_SECRET_ACCESS_KEY="$assumed_secret_key" AWS_SESSION_TOKEN="$assumed_session_token" \
    aws s3api list-object-versions --bucket "$AWS_S3_BUCKET" --prefix "tenants/tnt_acceptanceprobe/" --max-keys 1 --output json >/dev/null
  unset assumed_role assumed_access_key assumed_secret_key assumed_session_token
  pass "Live STS AssumeRole and tenant-tagged S3 version listing succeeded without writing data"
fi

if [[ "${AWS_RUN_IAM_SIMULATION:-0}" == "1" ]]; then
  object_arn="arn:${partition}:s3:::$AWS_S3_BUCKET/tenants/tnt_acceptanceprobe/object.bin"
  simulation="$(aws iam simulate-principal-policy \
    --policy-source-arn "$AWS_TENANT_OBJECT_ROLE_ARN" \
    --action-names s3:PutObject s3:AbortMultipartUpload s3:DeleteObject \
    --resource-arns "$object_arn" \
    --context-entries ContextKeyName=aws:PrincipalTag/tenantId,ContextKeyValues=tnt_acceptanceprobe,ContextKeyType=string \
    --output json)"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "s3:PutObject" and .EvalDecision == "allowed")] | length == 1' <<<"$simulation" >/dev/null || fail "Tenant role is not allowed to PutObject in its tagged namespace"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "s3:AbortMultipartUpload" and .EvalDecision == "allowed")] | length == 1' <<<"$simulation" >/dev/null || fail "Tenant role is not allowed to abort its own multipart uploads"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "s3:DeleteObject" and .EvalDecision != "allowed")] | length == 1' <<<"$simulation" >/dev/null || fail "Tenant role unexpectedly has DeleteObject permission"
  kms_via_service="$(jq -r '.Statement[] | select(.Sid == "AllowS3ViaDedicatedBucket") | .Condition.StringLike["kms:ViaService"]' <<<"$data_key_policy")"
  kms_simulation="$(aws iam simulate-principal-policy \
    --policy-source-arn "$AWS_TENANT_OBJECT_ROLE_ARN" \
    --action-names kms:GenerateDataKey kms:Decrypt kms:Encrypt kms:GenerateDataKeyWithoutPlaintext kms:ScheduleKeyDeletion \
    --resource-arns "$AWS_KMS_DATA_KEY_ARN" \
    --context-entries \
      ContextKeyName=kms:ViaService,ContextKeyValues="$kms_via_service",ContextKeyType=string \
      ContextKeyName=kms:EncryptionContext:aws:s3:arn,ContextKeyValues="$expected_bucket_arn",ContextKeyType=string \
    --output json)"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "kms:GenerateDataKey" and .EvalDecision == "allowed")] | length == 1' <<<"$kms_simulation" >/dev/null || fail "Tenant role cannot generate data keys for the dedicated KMS key"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "kms:Decrypt" and .EvalDecision == "allowed")] | length == 1' <<<"$kms_simulation" >/dev/null || fail "Tenant role cannot decrypt with the dedicated KMS key"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "kms:ScheduleKeyDeletion" and .EvalDecision != "allowed")] | length == 1' <<<"$kms_simulation" >/dev/null || fail "Tenant role unexpectedly has KMS key-administration permission"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "kms:Encrypt" and .EvalDecision != "allowed")] | length == 1' <<<"$kms_simulation" >/dev/null || fail "Tenant role unexpectedly has direct KMS Encrypt permission"
  jq -e '[.EvaluationResults[] | select(.EvalActionName == "kms:GenerateDataKeyWithoutPlaintext" and .EvalDecision != "allowed")] | length == 1' <<<"$kms_simulation" >/dev/null || fail "Tenant role unexpectedly has direct non-S3 data-key permission"
  kms_direct_simulation="$(aws iam simulate-principal-policy \
    --policy-source-arn "$AWS_TENANT_OBJECT_ROLE_ARN" \
    --action-names kms:GenerateDataKey kms:Decrypt \
    --resource-arns "$AWS_KMS_DATA_KEY_ARN" \
    --output json)"
  jq -e '[.EvaluationResults[] | select((.EvalActionName == "kms:GenerateDataKey" or .EvalActionName == "kms:Decrypt") and .EvalDecision != "allowed")] | length == 2' <<<"$kms_direct_simulation" >/dev/null || fail "Tenant role can use the data key directly outside S3"
  wrong_bucket_arn="arn:${partition}:s3:::o-api-tenant-context-probe"
  kms_wrong_context="$(aws iam simulate-principal-policy \
    --policy-source-arn "$AWS_TENANT_OBJECT_ROLE_ARN" \
    --action-names kms:GenerateDataKey kms:Decrypt \
    --resource-arns "$AWS_KMS_DATA_KEY_ARN" \
    --context-entries \
      ContextKeyName=kms:ViaService,ContextKeyValues="$kms_via_service",ContextKeyType=string \
      ContextKeyName=kms:EncryptionContext:aws:s3:arn,ContextKeyValues="$wrong_bucket_arn",ContextKeyType=string \
    --output json)"
  jq -e '[.EvaluationResults[] | select((.EvalActionName == "kms:GenerateDataKey" or .EvalActionName == "kms:Decrypt") and .EvalDecision != "allowed")] | length == 2' <<<"$kms_wrong_context" >/dev/null || fail "Tenant role can use the data key with a different bucket encryption context"
  pass "IAM simulation confirms tenant KMS access is restricted to the configured S3 bucket context"
  pass "IAM simulation confirms tagged tenant write, multipart abort and denied delete"
fi


if [[ "${AWS_RUN_CROSS_REGION_DR_CHECK:-0}" == "1" ]]; then
  : "${AWS_DR_REPLICA_REGION:?AWS_DR_REPLICA_REGION is required}"
  : "${AWS_DR_REPLICA_BUCKET:?AWS_DR_REPLICA_BUCKET is required}"
  : "${AWS_DR_REPLICA_KMS_KEY_ARN:?AWS_DR_REPLICA_KMS_KEY_ARN is required}"
  [[ "$AWS_DR_REPLICA_REGION" != "$AWS_REGION" ]] || fail "Replica region must differ from the source region"
  IFS=: read -r _ replica_partition replica_service replica_key_region replica_account _ <<<"$AWS_DR_REPLICA_KMS_KEY_ARN"
  [[ "$replica_partition" == "$partition" && "$replica_service" == "kms" && "$replica_key_region" == "$AWS_DR_REPLICA_REGION" && "$replica_account" =~ ^[0-9]{12}$ ]] || fail "Replica KMS key ARN does not match the configured destination region"
  replica_location="$(aws s3api get-bucket-location --bucket "$AWS_DR_REPLICA_BUCKET" --query LocationConstraint --output text)"
  [[ "$replica_location" != "None" ]] || replica_location="us-east-1"
  [[ "$replica_location" == "$AWS_DR_REPLICA_REGION" ]] || fail "Replica bucket is not in AWS_DR_REPLICA_REGION"
  replica_versioning="$(aws s3api get-bucket-versioning --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  [[ "$(jq -r '.Status' <<<"$replica_versioning")" == "Enabled" ]] || fail "Replica bucket versioning is not enabled"
  replica_lock="$(aws s3api get-object-lock-configuration --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  [[ "$(jq -r '.ObjectLockConfiguration.ObjectLockEnabled' <<<"$replica_lock")" == "Enabled" ]] || fail "Replica bucket Object Lock is not enabled"
  [[ "$(jq -r '.ObjectLockConfiguration.Rule.DefaultRetention.Mode' <<<"$replica_lock")" == "COMPLIANCE" ]] || fail "Replica bucket default retention is not COMPLIANCE"
  [[ "$(jq -r '.ObjectLockConfiguration.Rule.DefaultRetention.Days' <<<"$replica_lock")" == "$AWS_REQUIRED_RETENTION_DAYS" ]] || fail "Replica bucket retention does not match the approved source retention"
  replica_encryption="$(aws s3api get-bucket-encryption --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  [[ "$(jq -r '.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm' <<<"$replica_encryption")" == "aws:kms" ]] || fail "Replica bucket does not default to SSE-KMS"
  [[ "$(jq -r '.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.KMSMasterKeyID' <<<"$replica_encryption")" == "$AWS_DR_REPLICA_KMS_KEY_ARN" ]] || fail "Replica bucket does not use the configured regional KMS key"
  replica_key="$(aws kms describe-key --key-id "$AWS_DR_REPLICA_KMS_KEY_ARN" --query KeyMetadata --output json)"
  [[ "$(jq -r '.KeyState' <<<"$replica_key")" == "Enabled" && "$(jq -r '.KeyUsage' <<<"$replica_key")" == "ENCRYPT_DECRYPT" ]] || fail "Replica KMS key is not enabled for encryption"
  rotation_enabled="$(aws kms get-key-rotation-status --key-id "$AWS_DR_REPLICA_KMS_KEY_ARN" --query KeyRotationEnabled --output text)"
  [[ "$rotation_enabled" == "True" || "$rotation_enabled" == "true" ]] || fail "Replica KMS key automatic rotation is not enabled"
  replica_access="$(aws s3api get-public-access-block --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  jq -e '.PublicAccessBlockConfiguration | .BlockPublicAcls == true and .IgnorePublicAcls == true and .BlockPublicPolicy == true and .RestrictPublicBuckets == true' <<<"$replica_access" >/dev/null || fail "Replica bucket public access block is incomplete"
  replica_ownership="$(aws s3api get-bucket-ownership-controls --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  jq -e '.OwnershipControls.Rules | any(.ObjectOwnership == "BucketOwnerEnforced")' <<<"$replica_ownership" >/dev/null || fail "Replica bucket ownership is not BucketOwnerEnforced"
  replica_policy_status="$(aws s3api get-bucket-policy-status --bucket "$AWS_DR_REPLICA_BUCKET" --output json)"
  [[ "$(jq -r '.PolicyStatus.IsPublic' <<<"$replica_policy_status")" == "false" ]] || fail "Replica bucket policy is public"
  replica_policy="$(aws s3api get-bucket-policy --bucket "$AWS_DR_REPLICA_BUCKET" --query Policy --output text)"
  jq -e '[.Statement[] | select(.Sid == "DenyInsecureTransport" and .Effect == "Deny" and .Condition.Bool["aws:SecureTransport"] == "false")] | length == 1' <<<"$replica_policy" >/dev/null || fail "Replica bucket policy does not deny insecure transport"
  jq -e '[.Statement[] | select(.Sid == "DenyWrongKmsKey" and .Effect == "Deny")] | length == 1' <<<"$replica_policy" >/dev/null || fail "Replica bucket policy does not deny an incorrect KMS key"
  replication="$(aws s3api get-bucket-replication --bucket "$AWS_S3_BUCKET" --output json)"
  jq -e --arg role "arn:$partition:iam::$account_id:role/OApiS3ReplicationRole" --arg bucket "arn:$partition:s3:::$AWS_DR_REPLICA_BUCKET" --arg key "$AWS_DR_REPLICA_KMS_KEY_ARN" '
    (.ReplicationConfiguration.Role == $role) and ([.ReplicationConfiguration.Rules[] | select(
      .ID == "TenantObjectsCrossRegionReplica" and .Status == "Enabled" and
      .Filter.Prefix == "tenants/" and
      .DeleteMarkerReplication.Status == "Disabled" and
      .Destination.Bucket == $bucket and
      .Destination.EncryptionConfiguration.ReplicaKmsKeyID == $key and
      .Destination.ReplicationTime.Status == "Enabled" and
      .Destination.ReplicationTime.Time.Minutes == 15 and
      .Destination.Metrics.Status == "Enabled"
    )] | length == 1)
  ' <<<"$replication" >/dev/null || fail "Source replication configuration does not match the reviewed role, destination, encryption, tenant prefix and RTC policy"
  pass "Cross-region replica region, KMS, versioning, Compliance retention, encryption, privacy and source replication configuration verified"
fi

echo "AWS operational acceptance preflight passed. This does not replace live fault-injection, backup/restore, regional DR, or security review."
