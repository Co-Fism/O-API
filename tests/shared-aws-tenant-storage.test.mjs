import test from 'node:test';
import assert from 'node:assert/strict';
import { AwsTenantObjectStorageService } from '../src/Shared/Aws/AwsTenantObjectStorageService.ts';

const identity = { source: 'verified-auth-context', tenantId: 'tnt_abcdefgh12345678' };
const calls = [];
const objects = {
  putObject: async input => { calls.push(['putObject', input]); return { versionId: 'v1', etag: 'e1', checksumSha256: 'sum' }; },
  getObject: async input => { calls.push(['getObject', input]); return { body: new Uint8Array(), versionId: null, contentType: null, checksumSha256: null, checksumVerified: false, etag: null }; },
  headObject: async input => { calls.push(['headObject', input]); return { versionId: null, contentLength: 1, checksumSha256: null, etag: null }; },
  getRetention: async input => { calls.push(['getRetention', input]); return { mode: null, retainUntil: null }; },
  listObjectVersions: async input => {
    calls.push(['listObjectVersions', input]);
    return {
      versions: [{ key: 'tenants/tnt_abcdefgh12345678/a.bin', versionId: 'v1', isLatest: true }],
      deleteMarkers: [],
      isTruncated: true,
      nextKeyMarker: 'tenants/tnt_abcdefgh12345678/a.bin',
      nextVersionIdMarker: 'v1',
    };
  },
};
const multipart = { upload: async input => { calls.push(['uploadMultipart', input]); return { versionId: 'v2', etag: 'e2', checksumSha256: input.checksumSha256, idempotent: false }; } };
const storage = () => new AwsTenantObjectStorageService(identity, 'o-api-tenant-storage-bucket', objects, multipart);

test('tenant storage facade prefixes every object operation and strips prefixes from list results', async () => {
  const facade = storage();
  assert.equal(Object.hasOwn(facade, 'objects'), false);
  assert.equal(Object.hasOwn(facade, 'multipart'), false);
  assert.equal(Object.hasOwn(facade, 'bucket'), false);
  assert.equal(typeof facade.deleteObject, 'undefined');
  await facade.putObject({ key: 'documents/id.bin', body: new Uint8Array([1]), contentType: 'application/octet-stream', objectLockMode: 'GOVERNANCE', retainUntil: new Date(0) });
  await facade.getObject({ key: 'documents/id.bin' });
  await facade.headObject({ key: 'documents/id.bin' });
  await facade.getRetention({ key: 'documents/id.bin' });
  const listed = await facade.listObjectVersions({ prefix: 'documents/' });
  assert.equal(calls[0][1].key, 'tenants/tnt_abcdefgh12345678/documents/id.bin');
  assert.equal(Object.hasOwn(calls[0][1], 'objectLockMode'), false, 'untrusted callers cannot weaken bucket Compliance retention');
  assert.equal(Object.hasOwn(calls[0][1], 'retainUntil'), false);
  assert.equal(calls[1][1].key, calls[0][1].key);
  assert.equal(calls[2][1].key, calls[0][1].key);
  assert.equal(calls[3][1].key, calls[0][1].key);
  assert.equal(calls[4][1].prefix, 'tenants/tnt_abcdefgh12345678/documents/');
  assert.equal(listed.versions[0].key, 'a.bin');
  assert.equal(listed.nextKeyMarker, 'a.bin');
});

test('tenant storage facade scopes multipart uploads and never accepts a caller bucket', async () => {
  await storage().uploadMultipart({
    key: 'large/archive.bin',
    body: (async function* () { yield new Uint8Array([1]); })(),
    contentType: 'application/octet-stream',
    expectedLength: 5 * 1024 * 1024,
    checksumSha256: 'A'.repeat(43) + '=',
    idempotencyKey: 'tenant-upload-operation-01',
  });
  const call = calls.find(item => item[0] === 'uploadMultipart')[1];
  assert.equal(call.bucket, 'o-api-tenant-storage-bucket');
  assert.equal(call.key, 'tenants/tnt_abcdefgh12345678/large/archive.bin');
  assert.equal(Object.hasOwn(call, 'tenantId'), false);
});

test('tenant storage facade rejects absolute, traversal and malformed tenant paths', async () => {
  const facade = storage();
  await assert.rejects(facade.getObject({ key: '../other-tenant/secret.bin' }), /AWS_TENANT_OBJECT_KEY_INVALID/);
  await assert.rejects(facade.getObject({ key: '/absolute.bin' }), /AWS_TENANT_OBJECT_KEY_INVALID/);
  assert.throws(() => new AwsTenantObjectStorageService({ source: 'request-body', tenantId: identity.tenantId }, 'o-api-tenant-storage-bucket', objects, multipart), /AWS_TENANT_IDENTITY_UNTRUSTED/);
});

test('tenant storage facade fails closed if list pagination returns an out-of-namespace key', async () => {
  const unsafeObjects = {
    ...objects,
    listObjectVersions: async () => ({
      versions: [{ key: 'tenants/tnt_anothertenant123456/secret.bin', versionId: 'v1', isLatest: true }],
      deleteMarkers: [], isTruncated: false, nextKeyMarker: null, nextVersionIdMarker: null,
    }),
  };
  const facade = new AwsTenantObjectStorageService(identity, 'o-api-tenant-storage-bucket', unsafeObjects, multipart);
  await assert.rejects(facade.listObjectVersions({}), /AWS_TENANT_OBJECT_NAMESPACE_VIOLATION/);
});

test('tenant storage close drains in-flight operations before destroying its SDK client', async () => {
  let finish;
  let destroyed = 0;
  const pendingResult = new Promise(resolve => { finish = resolve; });
  const delayedObjects = { ...objects, getObject: async () => pendingResult };
  const facade = new AwsTenantObjectStorageService(identity, 'o-api-tenant-storage-bucket', delayedObjects, multipart, () => { destroyed += 1; });
  const pending = facade.getObject({ key: 'slow/object.bin' });
  assert.equal(facade.isIdle, false);
  facade.close();
  assert.equal(facade.isClosing, true);
  assert.equal(destroyed, 0);
  await assert.rejects(facade.getObject({ key: 'new/object.bin' }), /AWS_TENANT_STORAGE_CLOSED/);
  finish({ body: new Uint8Array([1]) });
  await pending;
  assert.equal(destroyed, 1);
  assert.equal(facade.isIdle, true);
});

