import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = JSON.parse(readFileSync(new URL('../infra/aws/cloudformation/shared-aws-platform.json', import.meta.url), 'utf8'));
const replica = JSON.parse(readFileSync(new URL('../infra/aws/cloudformation/shared-aws-platform-replica.json', import.meta.url), 'utf8'));

test('cross-region replication is opt-in and only replicates tenant object versions', () => {
  assert.equal(source.Parameters.EnableCrossRegionReplication.Default, 'false');
  assert.deepEqual(source.Conditions.EnableCrossRegionReplication['Fn::Equals'], [{ Ref: 'EnableCrossRegionReplication' }, 'true']);
  assert.equal(source.Rules.RequireCompleteCrossRegionReplicationInputs.RuleCondition['Fn::Equals'][1], 'true');
  assert.equal(source.Rules.RequireCompleteCrossRegionReplicationInputs.Assertions.length, 3);
  const replication = source.Resources.PrivateObjectBucket.Properties.ReplicationConfiguration['Fn::If'];
  assert.equal(replication[0], 'EnableCrossRegionReplication');
  const config = replication[1];
  assert.equal(config.Rules.length, 1);
  const rule = config.Rules[0];
  assert.equal(rule.Status, 'Enabled');
  assert.equal(rule.Filter.Prefix, 'tenants/');
  assert.equal(rule.DeleteMarkerReplication.Status, 'Disabled');
  assert.equal(rule.SourceSelectionCriteria.SseKmsEncryptedObjects.Status, 'Enabled');
  assert.equal(rule.Destination.ReplicationTime.Time.Minutes, 15);
  assert.equal(rule.Destination.Metrics.EventThreshold.Minutes, 15);
  assert.deepEqual(replication[2], { Ref: 'AWS::NoValue' });
});

test('source replication role is absent of replication permissions until explicitly enabled', () => {
  const role = source.Resources.CrossRegionReplicationRole;
  assert.equal(role.Properties.RoleName, 'OApiS3ReplicationRole');
  assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement[0].Principal, { Service: 's3.amazonaws.com' });
  assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement[0].Condition.StringEquals['aws:SourceAccount'], { Ref: 'AWS::AccountId' });
  assert.deepEqual(role.Properties.AssumeRolePolicyDocument.Statement[0].Condition.ArnLike['aws:SourceArn'], { 'Fn::GetAtt': ['PrivateObjectBucket', 'Arn'] });
  const conditional = role.Properties.Policies['Fn::If'];
  assert.equal(conditional[0], 'EnableCrossRegionReplication');
  const statements = conditional[1][0].PolicyDocument.Statement;
  const allActions = statements.flatMap(statement => statement.Action);
  assert.ok(allActions.includes('s3:GetObjectRetention'));
  assert.ok(allActions.includes('s3:GetObjectLegalHold'));
  assert.ok(allActions.includes('s3:ReplicateObject'));
  assert.ok(allActions.includes('kms:Decrypt'));
  assert.ok(allActions.includes('kms:Encrypt'));
  assert.ok(!allActions.some(action => action === 's3:DeleteObject' || action === 's3:ReplicateDelete'));
  assert.deepEqual(conditional[2], { Ref: 'AWS::NoValue' });
});

test('destination replica has independent KMS, Object Lock, versioning and private ownership controls', () => {
  const key = replica.Resources.ReplicaEncryptionKey.Properties;
  assert.equal(key.EnableKeyRotation, true);
  assert.equal(key.KeySpec, 'SYMMETRIC_DEFAULT');
  const grant = key.KeyPolicy.Statement.find(statement => statement.Sid === 'AllowSourceReplicationRoleToEncryptReplica');
  assert.deepEqual(grant.Action, ['kms:Encrypt', 'kms:GenerateDataKey', 'kms:DescribeKey']);
  assert.ok(grant.Condition.StringEquals['kms:ViaService']);
  assert.ok(grant.Condition.StringEquals['kms:EncryptionContext:aws:s3:arn']);
  const bucket = replica.Resources.ReplicaBucket.Properties;
  assert.equal(bucket.ObjectLockEnabled, true);
  assert.equal(bucket.ObjectLockConfiguration.Rule.DefaultRetention.Mode, 'COMPLIANCE');
  assert.equal(bucket.VersioningConfiguration.Status, 'Enabled');
  assert.equal(bucket.PublicAccessBlockConfiguration.BlockPublicAcls, true);
  assert.equal(bucket.PublicAccessBlockConfiguration.BlockPublicPolicy, true);
  assert.equal(bucket.OwnershipControls.Rules[0].ObjectOwnership, 'BucketOwnerEnforced');
  assert.equal(bucket.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault.SSEAlgorithm, 'aws:kms');
});

test('destination bucket policy is TLS-only and grants replication without object deletion', () => {
  const statements = replica.Resources.ReplicaBucketPolicy.Properties.PolicyDocument.Statement;
  assert.ok(statements.some(statement => statement.Effect === 'Deny' && statement.Condition.Bool?.['aws:SecureTransport'] === 'false'));
  const allow = statements.find(statement => statement.Sid === 'AllowSourceReplicationRole');
  assert.deepEqual(allow.Action, ['s3:ReplicateObject', 's3:ReplicateTags']);
  assert.ok(!JSON.stringify(statements).includes('s3:DeleteObject'));
  assert.ok(statements.some(statement => statement.Sid === 'DenyNonKmsEncryption'));
  assert.ok(statements.some(statement => statement.Sid === 'DenyWrongKmsKey'));
  assert.ok(statements.some(statement => statement.Sid === 'DenySseCustomerEncryption'));
});

test('live cross-region checks are opt-in, read-only and region-bound', () => {
  const script = readFileSync(new URL('../scripts/aws-operational-acceptance.sh', import.meta.url), 'utf8');
  assert.match(script, /AWS_RUN_CROSS_REGION_DR_CHECK/);
  assert.match(script, /AWS_DR_REPLICA_REGION/);
  assert.match(script, /AWS_DR_REPLICA_BUCKET/);
  assert.match(script, /AWS_DR_REPLICA_KMS_KEY_ARN/);
  assert.match(script, /Replica region must differ from the source region/);
  assert.match(script, /get-bucket-replication/);
  assert.match(script, /get-object-lock-configuration/);
});
