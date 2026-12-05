import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../infra/aws/iam/', import.meta.url);
const files = [
  'kms-signing-runtime.policy.json',
  'kms-verification-runtime.policy.json',
  'kms-envelope-encryption-runtime.policy.json',
  's3-tenant-object-writer.policy.json',
  's3-tenant-object-reader.policy.json',
  's3-bucket-administrator.policy.json',
];
const policies = Object.fromEntries(files.map(file => [file, JSON.parse(readFileSync(new URL(file, root), 'utf8'))]));

test('AWS IAM templates are valid, resource-scoped and do not grant wildcard actions/resources', () => {
  for (const [name, policy] of Object.entries(policies)) {
    assert.equal(policy.Version, '2012-10-17', name);
    assert.ok(Array.isArray(policy.Statement) && policy.Statement.length > 0, name);
    for (const statement of policy.Statement) {
      assert.equal(statement.Effect, 'Allow', name);
      const actions = Array.isArray(statement.Action) ? statement.Action : [statement.Action];
      const resources = Array.isArray(statement.Resource) ? statement.Resource : [statement.Resource];
      assert.ok(actions.every(action => typeof action === 'string' && !action.includes('*')), name);
      assert.ok(resources.every(resource => typeof resource === 'string' && resource !== '*' && resource.length > 0), name);
    }
  }
});

test('S3 tenant writer permits only the multipart abort capability needed by the bounded upload facade', () => {
  const writer = policies['s3-tenant-object-writer.policy.json'];
  const actions = writer.Statement.flatMap(statement => Array.isArray(statement.Action) ? statement.Action : [statement.Action]);
  assert.ok(actions.includes('s3:PutObject'));
  assert.ok(actions.includes('s3:AbortMultipartUpload'));
  assert.ok(!actions.includes('s3:DeleteObject'));
  assert.ok(!actions.includes('s3:DeleteObjectVersion'));
});

test('SaaS S3 runtime policies require a trusted tenant principal tag and never grant delete', () => {
  const writer = policies['s3-tenant-object-writer.policy.json'];
  const reader = policies['s3-tenant-object-reader.policy.json'];
  for (const policy of [writer, reader]) {
    const serialized = JSON.stringify(policy);
    assert.match(serialized, /aws:PrincipalTag\/tenantId/);
    assert.doesNotMatch(serialized, /s3:DeleteObject/);
    assert.doesNotMatch(serialized, /s3:DeleteObjectVersion/);
  }
});

test('KMS runtime policies are limited to cryptographic use and cannot administer keys', () => {
  for (const name of ['kms-signing-runtime.policy.json','kms-verification-runtime.policy.json','kms-envelope-encryption-runtime.policy.json']) {
    const serialized = JSON.stringify(policies[name]);
    assert.match(serialized, /\$\{KMS_KEY_ARN\}/);
    assert.doesNotMatch(serialized, /kms:CreateKey|kms:PutKeyPolicy|kms:ScheduleKeyDeletion|kms:DisableKey/);
  }
});
