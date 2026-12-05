import test from 'node:test';
import assert from 'node:assert/strict';
import { AwsTenantRoleCredentialProvider, createAwsStsAssumeRoleOperation } from '../src/Shared/Aws/AwsTenantRoleCredentialProvider.ts';

const roleArn = 'arn:aws:iam::123456789012:role/OApiTenantObjectAccess';
const tenantA = { source: 'verified-auth-context', tenantId: 'tnt_abcdefgh12345678' };
const tenantB = { source: 'verified-auth-context', tenantId: 'tnt_ijklmnop12345678' };
const credentials = (expiration = new Date(Date.now() + 15 * 60_000), suffix = 'a') => ({
  AccessKeyId: 'ASIA12345678' + suffix,
  SecretAccessKey: 'secret-access-key-value-' + suffix,
  SessionToken: 'session-token-value-long-enough-' + suffix,
  Expiration: expiration,
});

test('tenant STS provider uses only configured role and emits a single trusted tenant session tag', async () => {
  const requests = [];
  const provider = new AwsTenantRoleCredentialProvider({ roleArn }, async request => {
    requests.push(request);
    return credentials();
  });
  assert.equal(Object.hasOwn(provider, 'cache'), false, 'temporary AWS credentials must not be exposed as ordinary object properties');
  assert.equal(Object.hasOwn(provider, 'assumeRole'), false);
  await provider.forTenant(tenantA)();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].RoleArn, roleArn);
  assert.equal(requests[0].Tags.length, 1);
  assert.deepEqual(requests[0].Tags[0], { Key: 'tenantId', Value: tenantA.tenantId });
  assert.deepEqual(requests[0].TransitiveTagKeys, ['tenantId']);
  assert.match(requests[0].RoleSessionName, /^oapi-tenant-[a-f0-9]{24}$/);
  assert.doesNotMatch(requests[0].RoleSessionName, new RegExp(tenantA.tenantId));
});

test('tenant STS provider isolates credentials and coalesces concurrent refreshes', async () => {
  const requests = [];
  let calls = 0;
  const provider = new AwsTenantRoleCredentialProvider({ roleArn, maxCacheEntries: 2 }, async request => {
    requests.push(request);
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 5));
    return credentials(new Date(Date.now() + 15 * 60_000), String(calls));
  });
  const [a1, a2] = await Promise.all([provider.forTenant(tenantA)(), provider.forTenant(tenantA)()]);
  const b = await provider.forTenant(tenantB)();
  assert.equal(calls, 2);
  assert.equal(a1.accessKeyId, a2.accessKeyId);
  assert.notEqual(a1.accessKeyId, b.accessKeyId);
  assert.deepEqual(requests.map(request => request.Tags[0].Value).sort(), [tenantA.tenantId, tenantB.tenantId].sort());
});

test('tenant STS provider rejects untrusted identity, role override attempts and invalid credentials', async () => {
  let calls = 0;
  const provider = new AwsTenantRoleCredentialProvider({ roleArn }, async () => {
    calls += 1;
    return credentials(new Date(Date.now() + 1_000));
  });
  assert.throws(() => provider.forTenant({ source: 'request-body', tenantId: tenantA.tenantId }), /AWS_TENANT_IDENTITY_UNTRUSTED/);
  assert.throws(() => provider.forTenant({ source: 'verified-auth-context', tenantId: '../tenant' }), /AWS_TENANT_IDENTITY_UNTRUSTED/);
  assert.throws(() => new AwsTenantRoleCredentialProvider({ roleArn: 'arn:aws:iam::123456789012:role/*' }, async () => credentials()), /AWS_TENANT_ROLE_ARN_INVALID/);
  await assert.rejects(provider.forTenant(tenantA)(), /AWS_TENANT_ROLE_CREDENTIALS_INVALID/);
  assert.equal(calls, 1);
});

test('tenant STS provider enforces duration, cache and external-id bounds', () => {
  assert.throws(() => new AwsTenantRoleCredentialProvider({ roleArn, durationSeconds: 600 }, async () => credentials()), /AWS_TENANT_ROLE_OPTIONS_INVALID/);
  assert.throws(() => new AwsTenantRoleCredentialProvider({ roleArn, maxCacheEntries: 0 }, async () => credentials()), /AWS_TENANT_ROLE_OPTIONS_INVALID/);
  assert.throws(() => new AwsTenantRoleCredentialProvider({ roleArn, externalId: '\\n' }, async () => credentials()), /AWS_TENANT_ROLE_EXTERNAL_ID_INVALID/);
});


test('tenant STS provider bounds concurrent role assumptions', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = new AwsTenantRoleCredentialProvider({ roleArn, maxConcurrentAssumeRole: 1 }, async () => {
    await gate;
    return credentials();
  });
  const pending = provider.forTenant(tenantA)();
  await assert.rejects(provider.forTenant(tenantB)(), /AWS_TENANT_ROLE_CAPACITY_EXCEEDED/);
  release();
  await pending;
});


test('STS adapter maps the AWS SDK AssumeRole response and forwards abort cancellation', async () => {
  let receivedCommand;
  let receivedSignal;
  const signal = new AbortController().signal;
  const operation = createAwsStsAssumeRoleOperation({
    send: async (command, options) => {
      receivedCommand = command;
      receivedSignal = options.abortSignal;
      return { Credentials: credentials() };
    },
  }, input => ({ operation: 'AssumeRole', input }));
  const result = await operation({
    RoleArn: roleArn,
    RoleSessionName: 'oapi-tenant-0123456789abcdef01234567',
    DurationSeconds: 900,
    Tags: [{ Key: 'tenantId', Value: tenantA.tenantId }],
    TransitiveTagKeys: ['tenantId'],
  }, { abortSignal: signal });
  assert.equal(receivedCommand.operation, 'AssumeRole');
  assert.equal(receivedCommand.input.RoleArn, roleArn);
  assert.equal(receivedSignal, signal);
  assert.equal(result.AccessKeyId, 'ASIA12345678a');
});

test('tenant credential provider drains in-flight AssumeRole and clears cached credentials on shutdown', async () => {
  let releaseAssume;
  const blocked = new Promise(resolve => { releaseAssume = resolve; });
  const provider = new AwsTenantRoleCredentialProvider({ roleArn }, async () => {
    await blocked;
    return {
      AccessKeyId: 'ASIA12345678tenant',
      SecretAccessKey: 'secret-access-key-long-enough',
      SessionToken: 'session-token-long-enough-for-sts',
      Expiration: new Date(Date.now() + 15 * 60_000),
    };
  });
  const pending = provider.forTenant(tenantA)();
  const clearing = provider.clear();
  assert.throws(() => provider.forTenant(tenantA), /AWS_TENANT_CREDENTIAL_PROVIDER_CLOSED/);
  releaseAssume();
  await pending;
  await clearing;
});

