import test from 'node:test';
import assert from 'node:assert/strict';
import { AwsTenantRoleCredentialProvider } from '../src/Shared/Aws/AwsTenantRoleCredentialProvider.ts';
import { AwsTenantObjectStorageFactory } from '../src/Shared/Aws/AwsTenantObjectStorageFactory.ts';

const roleArn = 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess';
const tenantA = { source: 'verified-auth-context', tenantId: 'tnt_abcdefgh12345678' };
const tenantB = { source: 'verified-auth-context', tenantId: 'tnt_ijklmnop12345678' };

function factory(maxTenantClients = 1, resolveIdentity = () => tenantA) {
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
  }, credentials, resolveIdentity);
}

test('tenant storage factory caches per-tenant clients and evicts only idle entries', async () => {
  let currentIdentity = tenantA;
  const storageFactory = factory(1, () => currentIdentity);
  assert.equal(typeof storageFactory.forTenant, 'undefined', 'public factory must not accept caller-selected tenant IDs');
  const a1 = storageFactory.forCurrentTenant();
  const a2 = storageFactory.forCurrentTenant();
  assert.equal(a1, a2);
  assert.equal(storageFactory.cachedTenantCount, 1);

  currentIdentity = tenantB;
  const b = storageFactory.forCurrentTenant();
  assert.notEqual(a1, b);
  assert.equal(a1.isClosing, true);
  assert.equal(storageFactory.cachedTenantCount, 1);
  await assert.rejects(a1.getObject({ key: 'file.bin' }), /AWS_TENANT_STORAGE_CLOSED/);

  assert.equal(await storageFactory.releaseCurrentTenant(), true);
  assert.equal(storageFactory.cachedTenantCount, 0);
  const b2 = storageFactory.forCurrentTenant();
  assert.notEqual(b, b2);
  await storageFactory.close();
  assert.equal(b2.isClosing, true);
  assert.throws(() => storageFactory.forCurrentTenant(), /AWS_TENANT_STORAGE_FACTORY_CLOSED/);
});

test('tenant storage factory validates resolver output and enforces its client cache bound', async () => {
  const untrustedFactory = factory(1, () => ({ source: 'request-body', tenantId: tenantA.tenantId }));
  assert.throws(() => untrustedFactory.forCurrentTenant(), /AWS_TENANT_IDENTITY_UNTRUSTED/);
  const storageFactory = factory(1);
  storageFactory.forCurrentTenant();
  assert.throws(() => new AwsTenantObjectStorageFactory({
    region: 'eu-central-1', bucket: 'o-api-tenant-data-bucket', maxAttempts: 3, requestTimeoutMs: 1000, maxTenantClients: 0,
  }, new AwsTenantRoleCredentialProvider({ roleArn }, async () => ({
    AccessKeyId: 'ASIA12345678tenant',
    SecretAccessKey: 'secret-access-key-long-enough',
    SessionToken: 'session-token-long-enough-for-sts',
    Expiration: new Date(Date.now() + 15 * 60_000),
  }))), /AWS_TENANT_STORAGE_CACHE_LIMIT_INVALID/);
  assert.equal(storageFactory.cachedTenantCount, 1);
  await storageFactory.releaseCurrentTenant();
});
