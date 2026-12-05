import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const template = JSON.parse(readFileSync(new URL('../infra/aws/cloudformation/shared-aws-platform.json', import.meta.url), 'utf8'));
const replicaTemplate = JSON.parse(readFileSync(new URL('../infra/aws/cloudformation/shared-aws-platform-replica.json', import.meta.url), 'utf8'));

test('Compliance retention must be an explicit deployment decision with no implicit default', () => {
  assert.equal(template.Parameters.RetentionDays.Default, undefined);
  assert.equal(replicaTemplate.Parameters.RetentionDays.Default, undefined);
  assert.equal(template.Parameters.RetentionDays.MinValue, 1);
  assert.equal(replicaTemplate.Parameters.RetentionDays.MinValue, 1);
  assert.equal(template.Parameters.RetentionDays.MaxValue, 3650);
  assert.equal(replicaTemplate.Parameters.RetentionDays.MaxValue, 3650);
});

test('AWS baseline provisions separate asymmetric signing and symmetric data-encryption keys', () => {
  const resources = template.Resources;
  assert.equal(resources.DataEncryptionKey.Type, 'AWS::KMS::Key');
  assert.equal(resources.DataEncryptionKey.Properties.KeySpec, 'SYMMETRIC_DEFAULT');
  assert.equal(resources.DataEncryptionKey.Properties.KeyUsage, 'ENCRYPT_DECRYPT');
  assert.equal(resources.DataEncryptionKey.Properties.EnableKeyRotation, true);
  assert.equal(resources.SigningKey.Properties.KeySpec, 'ECC_NIST_P256');
  assert.equal(resources.SigningKey.Properties.KeyUsage, 'SIGN_VERIFY');
  assert.equal(resources.SigningKey.Properties.EnableKeyRotation, undefined);
  assert.ok(JSON.stringify(resources.SigningKey.Properties.KeyPolicy).includes('SigningRoleArn'));
  assert.ok(JSON.stringify(resources.SigningKey.Properties.KeyPolicy).includes('VerificationRoleArn'));
});

test('AWS baseline creates a private, versioned, Compliance-locked SSE-KMS bucket', () => {
  for (const resource of ['DataEncryptionKey', 'SigningKey', 'PrivateObjectBucket', 'PrivateObjectBucketPolicy']) {
    assert.equal(template.Resources[resource].DeletionPolicy, 'Retain');
    assert.equal(template.Resources[resource].UpdateReplacePolicy, 'Retain');
  }
  const bucketPolicy = template.Resources.PrivateObjectBucketPolicy.Properties.PolicyDocument.Statement;
  const bucketPolicySids = new Set(bucketPolicy.map(statement => statement.Sid));
  assert.ok(bucketPolicySids.has('DenyInsecureTransport'));
  assert.ok(bucketPolicySids.has('DenyNonKmsEncryption'));
  assert.ok(bucketPolicySids.has('DenyWrongKmsKey'));
  assert.ok(bucketPolicySids.has('DenyKmsWithoutKeyId'));
  const missingKeyId = bucketPolicy.find(statement => statement.Sid === 'DenyKmsWithoutKeyId');
  assert.equal(missingKeyId.Condition.StringEquals['s3:x-amz-server-side-encryption'], 'aws:kms');
  assert.equal(missingKeyId.Condition.Null['s3:x-amz-server-side-encryption-aws-kms-key-id'], 'true');
  const replicaPolicy = replicaTemplate.Resources.ReplicaBucketPolicy.Properties.PolicyDocument.Statement;
  const replicaMissingKeyId = replicaPolicy.find(statement => statement.Sid === 'DenyKmsWithoutKeyId');
  assert.ok(replicaMissingKeyId);
  assert.equal(replicaMissingKeyId.Condition.StringEquals['s3:x-amz-server-side-encryption'], 'aws:kms');
  assert.equal(replicaMissingKeyId.Condition.Null['s3:x-amz-server-side-encryption-aws-kms-key-id'], 'true');
  assert.ok(bucketPolicySids.has('DenySseCustomerEncryption'));
  const nonKms = bucketPolicy.find(statement => statement.Sid === 'DenyNonKmsEncryption');
  assert.equal(nonKms.Condition.StringNotEquals['s3:x-amz-server-side-encryption'], 'aws:kms');
  assert.equal(nonKms.Condition.Null['s3:x-amz-server-side-encryption'], 'false');
  const bucket = template.Resources.PrivateObjectBucket.Properties;
  assert.equal(bucket.ObjectLockEnabled, true);
  assert.equal(bucket.ObjectLockConfiguration.ObjectLockEnabled, 'Enabled');
  assert.equal(bucket.ObjectLockConfiguration.Rule.DefaultRetention.Mode, 'COMPLIANCE');
  assert.equal(bucket.VersioningConfiguration.Status, 'Enabled');
  assert.equal(bucket.PublicAccessBlockConfiguration.BlockPublicAcls, true);
  assert.equal(bucket.PublicAccessBlockConfiguration.IgnorePublicAcls, true);
  assert.equal(bucket.PublicAccessBlockConfiguration.BlockPublicPolicy, true);
  assert.equal(bucket.PublicAccessBlockConfiguration.RestrictPublicBuckets, true);
  assert.equal(bucket.OwnershipControls.Rules[0].ObjectOwnership, 'BucketOwnerEnforced');
  assert.equal(bucket.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm, 'aws:kms');
  assert.equal(bucket.BucketEncryption.ServerSideEncryptionConfiguration[0].BucketKeyEnabled, true);
  const tenantRole = template.Resources.TenantObjectAccessRole.Properties;
  const trust = tenantRole.AssumeRolePolicyDocument.Statement[0];
  assert.deepEqual(trust.Principal.AWS, { Ref: 'TenantIdentityBrokerRoleArn' });
  assert.deepEqual(trust.Action, ['sts:AssumeRole', 'sts:TagSession']);
  assert.deepEqual(trust.Condition['ForAllValues:StringEquals']['aws:TagKeys'], ['tenantId']);
  assert.equal(trust.Condition.StringLike['aws:RequestTag/tenantId'], 'tnt_*');
  const tenantPolicy = tenantRole.Policies[0].PolicyDocument;
  const tenantKms = tenantPolicy.Statement.find(statement => statement.Sid === 'UseOnlyPlatformDataKey');
  assert.deepEqual(tenantKms.Action, ['kms:GenerateDataKey', 'kms:Decrypt']);
  assert.equal(tenantKms.Condition.StringEquals['kms:ViaService']['Fn::Sub'], 's3.${AWS::Region}.${AWS::URLSuffix}');
  assert.equal(tenantKms.Condition.StringEquals['kms:EncryptionContext:aws:s3:arn']['Fn::Sub'], 'arn:${AWS::Partition}:s3:::${BucketName}');
  const tenantPolicyText = JSON.stringify(tenantPolicy);
  assert.ok(tenantPolicyText.includes('aws:PrincipalTag/tenantId'));
  assert.match(tenantPolicyText, /s3:AbortMultipartUpload/);
  assert.doesNotMatch(tenantPolicyText, /s3:DeleteObject/);
  assert.doesNotMatch(tenantPolicyText, /s3:DeleteObjectVersion/);
  const policy = template.Resources.PrivateObjectBucketPolicy.Properties.PolicyDocument;
  assert.ok(policy.Statement.some(statement => statement.Effect === 'Deny' && statement.Condition?.Bool?.['aws:SecureTransport'] === 'false'));
});

test('live AWS acceptance is opt-in and fails closed without explicit operator acknowledgement', () => {
  const script = readFileSync(new URL('../scripts/aws-operational-acceptance.sh', import.meta.url), 'utf8');
  assert.match(script, /AWS_OPERATIONAL_ACCEPTANCE/);
  assert.match(script, /AWS_EXPECTED_ACCOUNT_ID/);
  assert.match(script, /account_id.*AWS_EXPECTED_ACCOUNT_ID/);
  assert.match(script, /AWS_REQUIRED_RETENTION_DAYS/);
  assert.match(script, /get-key-rotation-status/);
  assert.match(script, /get-object-lock-configuration/);
  assert.match(script, /get-public-access-block/);
  assert.match(script, /BucketOwnerEnforced/);
  assert.match(script, /simulate-principal-policy/);
  assert.match(script, /kms:GenerateDataKey/);
  assert.match(script, /kms:ScheduleKeyDeletion/);
  assert.match(script, /DenyNonKmsEncryption/);
  assert.match(script, /DenyWrongKmsKey/);
  assert.match(script, /DenySseCustomerEncryption/);
  assert.match(script, /BucketKeyEnabled/);
  assert.match(script, /AllowS3ViaDedicatedBucket/);
  assert.match(script, /kms:ViaService/);
  assert.match(script, /kms_direct_simulation/);
  assert.match(script, /kms_wrong_context/);
  assert.match(script, /AWS_RUN_LIVE_TENANT_STS/);
  assert.match(script, /assume-role/);
  assert.match(script, /list-object-versions/);
});
