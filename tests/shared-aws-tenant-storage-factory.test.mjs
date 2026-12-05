import test from 'node:test';
import assert from 'node:assert/strict';
import { AwsTenantRoleCredentialProvider } from '../src/Shared/Aws/AwsTenantRoleCredentialProvider.ts';
import { AwsTenantObjectStorageFactory } from '../src/Shared/Aws/AwsTenantObjectStorageFactory.ts';

const roleArn = 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess';
const tenantA = { source: 'verified-auth-context', tenantId: 'tnt_abcdefgh12345678' };
const tenantB = { source: 'verified-auth-context', tenantId: 'tnt_ijklmnop12345678' };

function factory(maxTenantClients = 1) {
  const credentials = new AwsTenantRoleCredentialProvider({ roleArn }, async () => ({
    AccessKeyId: 'ASIA12345678tenant',
    SecretAccessKey: 'secret-access-key-long-enough',
    SessionToken: 'session-token-long-enough-for-sts',
    Expiration: new Date(Date.now() + 15 * 60_000),
  }));
  return new AwsTenantObjectStorageFactory({
    region: 'eu-central-1',
    bucket: 'o-api-tenant-data-bucket',
    maxAttempts: 3,
    requestTimeoutMs: 1000,
    maxTenantClients,
  }, credentials);
}

test('tenant storage factory caches per-tenant clients and evicts only idle entries', async () => {
  const storageFactory = factory(1);
  const a1 = storageFactory.forTenant(tenantA);
  const a2 = storageFactory.forTenant(tenantA);
  assert.equal(a1, a2);
  assert.equal(storageFactory.cachedTenantCount, 1);

  const b = storageFactory.forTenant(tenantB);
  assert.notEqual(a1, b);
  assert.equal(a1.isClosing, true);
  assert.equal(storageFactory.cachedTenantCount, 1);
  await assert.rejects(a1.getObject({ key: 'file.bin' }), /AWS_TENANT_STORAGE_CLOSED/);

  assert.equal(storageFactory.release(tenantB), true);
  assert.equal(storageFactory.cachedTenantCount, 0);
  const b2 = storageFactory.forTenant(tenantB);
  assert.notEqual(b, b2);
  storageFactory.close();
  assert.equal(b2.isClosing, true);
  assert.throws(() => storageFactory.forTenant(tenantA), /AWS_TENANT_STORAGE_FACTORY_CLOSED/);
});

test('tenant storage factory validates identity and enforces its client cache bound', () => {
  const storageFactory = factory(1);
  assert.throws(() => storageFactory.forTenant({ source: 'request-body', tenantId: tenantA.tenantId }), /AWS_TENANT_IDENTITY_UNTRUSTED/);
  const a = storageFactory.forTenant(tenantA);
  assert.throws(() => new AwsTenantObjectStorageFactory({
    region: 'eu-central-1', bucket: 'o-api-tenant-data-bucket', maxAttempts: 3, requestTimeoutMs: 1000, maxTenantClients: 0,
  }, new AwsTenantRoleCredentialProvider({ roleArn }, async () => ({
    AccessKeyId: 'ASIA12345678tenant',
    SecretAccessKey: 'secret-access-key-long-enough',
    SessionToken: 'session-token-long-enough-for-sts',
    Expiration: new Date(Date.now() + 15 * 60_000),
  }))), /AWS_TENANT_STORAGE_CACHE_LIMIT_INVALID/);
  assert.equal(storageFactory.cachedTenantCount, 1);
  storageFactory.release(tenantA);
});
